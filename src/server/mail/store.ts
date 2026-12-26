import "server-only";
import { randomBytes } from "node:crypto";
import { getObject, putObject, serveObject } from "@/server/storage";

export type MailAddress = { name?: string | null; address: string };
export type MailAttachmentMeta = { id: string; filename: string; contentType: string; size: number };

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

function attachmentKey(tenantId: string, id: string) {
  if (!/^[a-z0-9]+$/.test(id)) throw new Error("bad attachment id");
  return `${tenantId}/mail/${id}.bin`;
}

/** 把附件存到 <tenantId>/mail/<id>.bin（OSS 或本地），返回元数据 */
export async function saveAttachment(
  tenantId: string,
  file: { filename?: string | null; contentType?: string | null; content: Buffer },
): Promise<MailAttachmentMeta> {
  const id = randomBytes(12).toString("hex");
  const meta = {
    id,
    filename: (file.filename || "attachment").slice(0, 200),
    contentType: file.contentType || "application/octet-stream",
    size: file.content.length,
  };
  await putObject(attachmentKey(tenantId, id), file.content, { contentType: meta.contentType });
  return meta;
}

export const attachmentKeyOf = (tenantId: string, id: string) => attachmentKey(tenantId, id);

export function readAttachment(tenantId: string, id: string) {
  return getObject(attachmentKey(tenantId, id));
}

/** 下载附件（调用方已做权限校验） */
export function serveAttachment(tenantId: string, att: MailAttachmentMeta) {
  return serveObject(attachmentKey(tenantId, att.id), { contentType: att.contentType, filename: att.filename, download: true });
}

export function asAttachments(json: unknown): MailAttachmentMeta[] {
  return Array.isArray(json) ? (json as MailAttachmentMeta[]) : [];
}

export function asAddresses(json: unknown): MailAddress[] {
  return Array.isArray(json) ? (json as MailAddress[]) : [];
}

export function formatAddress(a: MailAddress) {
  return a.name ? `${a.name} <${a.address}>` : a.address;
}

/** HTML → 纯文本摘要 */
export function htmlToText(html: string) {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

export function makeSnippet(text: string | null | undefined) {
  if (!text) return "";
  // 去掉引用的历史邮件
  const body = text.split(/\n(?:On .{5,200}wrote:|-{2,}\s*Original Message|发件人[:：]|From: )/)[0];
  return body.replace(/\s+/g, " ").trim().slice(0, 200);
}

export function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 提取纯文本中的 HTTP(S) 链接（自动剥离末尾常见标点/右括号，与 textToHtml 保持一致） */
export function extractUrlsFromText(text: string): Set<string> {
  const out = new Set<string>();
  const re = /https?:\/\/[^\s<>"']+/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const cleaned = m[0].replace(/[.,;:!?)\]}]+$/, "");
    if (cleaned.length > 8) out.add(cleaned);
  }
  return out;
}

/** 纯文本正文 → 简单 HTML（保留换行，网址变链接且不吞入末尾标点/尖括号） */
export function textToHtml(text: string) {
  const parts: string[] = [];
  const re = /https?:\/\/[^\s<>"']+/gi;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(escapeHtml(text.slice(last, m.index)));
    const raw = m[0];
    const url = raw.replace(/[.,;:!?)\]}]+$/, "");
    const tail = raw.slice(url.length);
    if (url.length > 8) {
      const escUrl = escapeHtml(url);
      parts.push(`<a href="${escUrl}">${escUrl}</a>`);
    } else {
      parts.push(escapeHtml(url));
    }
    if (tail) parts.push(escapeHtml(tail));
    last = m.index + raw.length;
  }
  if (last < text.length) parts.push(escapeHtml(text.slice(last)));
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;white-space:pre-wrap">${parts.join("")}</div>`;
}
