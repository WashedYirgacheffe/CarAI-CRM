import "server-only";
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import { prisma } from "@/server/db";
import { archiveMail } from "@/server/mail/archive";
import { onInboundMail } from "@/server/mail/track";
import { configOf, friendlyError, imapClient } from "@/server/mail/client";
import { MAX_ATTACHMENT_BYTES, htmlToText, makeSnippet, saveAttachment, type MailAddress, type MailAttachmentMeta } from "@/server/mail/store";
import type { MailFolder } from "@/generated/prisma/client";

/** 首次同步只拉最近 N 天、最多 M 封，避免老邮箱一次拉几万封 */
const FIRST_SYNC_DAYS = 30;
const FIRST_SYNC_MAX = 300;
/** 每次增量同步每个文件夹最多处理的邮件数，剩下的下一轮继续 */
const BATCH_MAX = 200;
const LOCK_MS = 10 * 60_000;

type FolderState = { uidValidity: string; lastUid: number };
type SyncState = Record<string, FolderState>;

export type SyncResult = { ok: boolean; added: number; error?: string; skipped?: boolean };

function addresses(v: AddressObject | AddressObject[] | undefined): MailAddress[] {
  if (!v) return [];
  const list = Array.isArray(v) ? v : [v];
  return list
    .flatMap((o) => o.value)
    .filter((a) => a.address)
    .map((a) => ({ name: a.name || null, address: a.address!.toLowerCase() }));
}

function stripNulls(s: string): string {
  return s.includes("\u0000") ? s.replace(/\u0000/g, "") : s;
}

function isAutomated(p: ParsedMail) {
  const h = p.headers;
  const auto = String(h.get("auto-submitted") ?? "");
  return h.has("list-unsubscribe") || h.has("list-id") || (auto !== "" && auto !== "no") || /bulk|list|junk/i.test(String(h.get("precedence") ?? ""));
}

/** 同步一个邮箱的收件箱和已发送。会抢占租约，正在同步时直接返回 skipped。 */
export async function syncMailAccount(accountId: string): Promise<SyncResult> {
  const now = new Date();
  const { count } = await prisma.mailAccount.updateMany({
    where: { id: accountId, status: { not: "PAUSED" }, OR: [{ syncLockUntil: null }, { syncLockUntil: { lt: now } }] },
    data: { syncLockUntil: new Date(now.getTime() + LOCK_MS) },
  });
  if (!count) return { ok: true, added: 0, skipped: true };

  const account = await prisma.mailAccount.findUniqueOrThrow({ where: { id: accountId } });
  const state = { ...((account.syncState ?? {}) as SyncState) };
  let added = 0;
  let client: ReturnType<typeof imapClient> | null = null;
  try {
    client = imapClient(configOf(account));
    client.on("error", () => {});
    await client.connect();
    const boxes = await client.list();
    const sent =
      boxes.find((b) => b.specialUse === "\\Sent") ?? boxes.find((b) => /^(sent|sent items|sent messages|已发送|已发送邮件)$/i.test(b.name));
    const folders: [string, MailFolder][] = [["INBOX", "INBOX"]];
    if (sent) folders.push([sent.path, "SENT"]);
    const junk = junkBox(boxes);
    if (junk) folders.push([junk.path, "JUNK"]);

    for (const [path, folder] of folders) {
      added += await syncFolder(client, account, path, folder, state);
      await prisma.mailAccount.update({ where: { id: accountId }, data: { syncState: state } });
    }
    await client.logout().catch(() => {});
    // 若同步期间用户手动暂停了邮箱，不要把 PAUSED 覆盖回 ACTIVE
    const updated = await prisma.mailAccount.updateMany({
      where: { id: accountId, status: { not: "PAUSED" } },
      data: { status: "ACTIVE", lastError: null, lastSyncAt: new Date(), syncLockUntil: null },
    });
    if (!updated.count) {
      await prisma.mailAccount.update({ where: { id: accountId }, data: { lastSyncAt: new Date(), syncLockUntil: null } });
    }
    return { ok: true, added };
  } catch (e) {
    client?.close();
    const error = friendlyError(e);
    const updated = await prisma.mailAccount.updateMany({
      where: { id: accountId, status: { not: "PAUSED" } },
      data: { status: "ERROR", lastError: error, lastSyncAt: new Date(), syncLockUntil: null, syncState: state },
    });
    if (!updated.count) {
      await prisma.mailAccount.update({ where: { id: accountId }, data: { syncLockUntil: null, syncState: state } });
    }
    return { ok: false, added, error };
  }
}

type Account = Awaited<ReturnType<typeof prisma.mailAccount.findUniqueOrThrow>>;

async function syncFolder(client: ReturnType<typeof imapClient>, account: Account, path: string, folder: MailFolder, state: SyncState) {
  const lock = await client.getMailboxLock(path);
  try {
    const mailbox = client.mailbox;
    if (!mailbox) return 0;
    const validity = String(mailbox.uidValidity);
    const prev = state[path];
    let uids: number[];
    if (!prev || prev.uidValidity !== validity) {
      // UIDVALIDITY 变更意味着服务器重建了该文件夹的 UID 序号，先解绑旧记录的 (folderPath, uid) 避免新邮件被误判为已存在
      if (prev && prev.uidValidity !== validity) {
        await prisma.mailMessage.updateMany({
          where: { accountId: account.id, folderPath: path },
          data: { folderPath: null, uid: null },
        });
      }
      const since = new Date(Date.now() - FIRST_SYNC_DAYS * 86_400_000);
      const found = (await client.search({ since }, { uid: true })) || [];
      uids = found.sort((a, b) => a - b).slice(-FIRST_SYNC_MAX);
      state[path] = { uidValidity: validity, lastUid: uids.length ? uids[0] - 1 : Number(mailbox.uidNext ?? 1) - 1 };
    } else {
      if (mailbox.exists === 0) return 0;
      const found = (await client.search({ uid: `${prev.lastUid + 1}:*` }, { uid: true })) || [];
      uids = found.filter((u) => u > prev.lastUid).sort((a, b) => a - b);
    }
    uids = uids.slice(0, BATCH_MAX);
    if (!uids.length) return 0;

    // 先拿大小和标记，过大的邮件只存信封
    const meta = new Map<number, { size: number; seen: boolean; date?: Date }>();
    for await (const msg of client.fetch(uids.join(","), { uid: true, size: true, flags: true, internalDate: true }, { uid: true })) {
      meta.set(msg.uid, {
        size: msg.size ?? 0,
        seen: msg.flags?.has("\\Seen") ?? false,
        date: msg.internalDate ? new Date(msg.internalDate) : undefined,
      });
    }

    let added = 0;
    for (const uid of uids) {
      const m = meta.get(uid);
      if (!m) continue;
      try {
        const exists = await prisma.mailMessage.findFirst({ where: { accountId: account.id, folderPath: path, uid }, select: { id: true } });
        if (!exists) {
          const msg = await client.fetchOne(String(uid), m.size > 40 * 1024 * 1024 ? { uid: true, envelope: true } : { uid: true, source: true }, {
            uid: true,
          });
          if (msg) {
            const ok = await storeMessage(account, path, folder, uid, m, msg.source ?? null, msg.envelope ?? null);
            if (ok) added++;
          }
        }
      } catch (e) {
        // 单封畸形邮件异常不阻断后续邮件同步
        console.error("[mail-sync] uid failed", account.id, path, uid, e instanceof Error ? e.message : e);
      }
      state[path].lastUid = uid;
    }
    return added;
  } finally {
    lock.release();
  }
}

async function storeMessage(
  account: Account,
  path: string,
  folder: MailFolder,
  uid: number,
  meta: { seen: boolean; date?: Date },
  source: Buffer | null,
  envelope: { subject?: string; from?: { name?: string; address?: string }[]; messageId?: string } | null,
) {
  let parsed: ParsedMail | null = null;
  if (source) {
    try {
      parsed = await simpleParser(source, { skipImageLinks: true, skipTextToHtml: true });
    } catch {
      parsed = null;
    }
  }
  const from = parsed
    ? addresses(parsed.from)[0]
    : envelope?.from?.[0]?.address
      ? { name: envelope.from[0].name ?? null, address: envelope.from[0].address.toLowerCase() }
      : undefined;
  const messageId = parsed?.messageId ?? envelope?.messageId ?? null;

  // 本系统发出的邮件：已经存过一份（folderPath 为空），这里只补上 IMAP 位置
  if (messageId) {
    const local = await prisma.mailMessage.findFirst({ where: { accountId: account.id, messageId, folder } });
    if (local) {
      if (!local.folderPath) await prisma.mailMessage.update({ where: { id: local.id }, data: { folderPath: path, uid } });
      return false;
    }
  }

  const to = parsed ? addresses(parsed.to) : [];
  const cc = parsed ? addresses(parsed.cc) : [];
  const rawHtml = parsed?.html ? stripNulls(String(parsed.html)) : null;
  const rawText = parsed?.text ? stripNulls(parsed.text) : rawHtml ? htmlToText(rawHtml) : null;
  const subject = stripNulls(parsed?.subject ?? envelope?.subject ?? "").slice(0, 500);
  const date = parsed?.date ?? meta.date ?? new Date();

  const attachments: MailAttachmentMeta[] = [];
  for (const a of parsed?.attachments ?? []) {
    if (a.related || a.size > MAX_ATTACHMENT_BYTES) continue;
    attachments.push(await saveAttachment(account.tenantId, { filename: a.filename, contentType: a.contentType, content: a.content }));
  }

  const snippet = makeSnippet(rawText);
  const fromAddr = {
    name: from?.name ? stripNulls(from.name) : null,
    address: stripNulls(from?.address || "unknown"),
  };
  const direction = folder === "SENT" ? "out" : "in";
  const automated = parsed ? isAutomated(parsed) : true;
  // 垃圾邮件不自动归档到客户动态/刷新触达时间，用户标记「不是垃圾邮件」后再人工归档
  const linked =
    folder === "JUNK"
      ? { customerId: null, contactId: null, leadId: null }
      : await archiveMail({
          tenantId: account.tenantId,
          accountId: account.id,
          userId: account.userId,
          ownAddress: account.email,
          autoLead: account.autoLead,
          direction,
          from: fromAddr,
          to,
          cc,
          subject,
          snippet,
          body: rawText ?? snippet,
          date,
          automated,
        });

  const refs = parsed?.references;
  const refList = (Array.isArray(refs) ? refs : refs ? [refs] : []).map(stripNulls);
  const created = await prisma.mailMessage.create({
    data: {
      tenantId: account.tenantId,
      accountId: account.id,
      folder,
      folderPath: path,
      uid,
      messageId: messageId ? stripNulls(messageId) : null,
      inReplyTo: parsed?.inReplyTo ? stripNulls(parsed.inReplyTo) : null,
      references: refList,
      fromAddr: fromAddr.address,
      fromName: fromAddr.name ?? null,
      toList: to,
      ccList: cc,
      subject,
      text: rawText?.slice(0, 200_000) ?? null,
      html: rawHtml ? rawHtml.slice(0, 1_000_000) : null,
      snippet,
      date,
      seen: folder === "SENT" ? true : meta.seen,
      isAutomated: automated,
      attachments,
      ...linked,
    },
    select: { id: true },
  });
  if (folder === "INBOX") {
    await onInboundMail({
      tenantId: account.tenantId,
      accountId: account.id,
      mailMessageId: created.id,
      fromAddr: fromAddr.address,
      fromName: fromAddr.name ?? null,
      subject,
      text: rawText,
      inReplyTo: parsed?.inReplyTo ? stripNulls(parsed.inReplyTo) : null,
      references: refList,
      date,
      isAutomated: automated,
    }).catch(() => {});
  }
  return true;
}

type Box = { path: string; name: string; specialUse?: string };

/** 垃圾邮件文件夹：优先看服务器标注，其次看常见名字 */
export function junkBox(boxes: Box[]) {
  return boxes.find((b) => b.specialUse === "\\Junk") ?? boxes.find((b) => /^(junk|spam|junk e-?mail|bulk mail|垃圾邮件|垃圾箱)$/i.test(b.name));
}

/** 批量在服务器上标记已读（按文件夹分组，失败不影响本地） */
export async function markManySeenOnServer(accountId: string, byPath: Map<string, number[]>) {
  const account = await prisma.mailAccount.findUnique({ where: { id: accountId } });
  if (!account || !byPath.size) return;
  const client = imapClient(configOf(account));
  client.on("error", () => {});
  try {
    await client.connect();
    for (const [path, uids] of byPath) {
      if (!uids.length) continue;
      const lock = await client.getMailboxLock(path);
      try {
        for (let i = 0; i < uids.length; i += 500) {
          await client.messageFlagsAdd(uids.slice(i, i + 500).join(","), ["\\Seen"], { uid: true });
        }
      } finally {
        lock.release();
      }
    }
    await client.logout();
  } catch {
    client.close();
  }
}

/** 「不是垃圾邮件」：在服务器上移回收件箱，返回新的 UID（拿不到就是 null） */
export async function moveToInboxOnServer(accountId: string, path: string, uid: number): Promise<number | null> {
  const account = await prisma.mailAccount.findUnique({ where: { id: accountId } });
  if (!account) return null;
  const client = imapClient(configOf(account));
  client.on("error", () => {});
  try {
    await client.connect();
    const lock = await client.getMailboxLock(path);
    let newUid: number | null = null;
    try {
      const r = await client.messageMove(String(uid), "INBOX", { uid: true });
      newUid = r ? (r.uidMap?.get(uid) ?? null) : null;
    } finally {
      lock.release();
    }
    await client.logout();
    return newUid;
  } catch {
    client.close();
    return null;
  }
}

/** 在服务器上标记已读（失败不影响本地） */
export async function markSeenOnServer(accountId: string, path: string, uid: number, seen: boolean) {
  const account = await prisma.mailAccount.findUnique({ where: { id: accountId } });
  if (!account) return;
  const client = imapClient(configOf(account));
  client.on("error", () => {});
  try {
    await client.connect();
    const lock = await client.getMailboxLock(path);
    try {
      if (seen) await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
      else await client.messageFlagsRemove(String(uid), ["\\Seen"], { uid: true });
    } finally {
      lock.release();
    }
    await client.logout();
  } catch {
    client.close();
  }
}
