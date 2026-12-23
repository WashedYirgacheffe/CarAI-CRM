import { after } from "next/server";
import { can, getCurrentUser } from "@/server/auth";
import { learnFromTurn, type TurnDigest } from "@/server/ai-learn";
import { aiConfigured } from "@/server/ai";
import { validThreadId } from "@/server/ai-threads";
import { runCanvasTurn, type Attachment, type CanvasEvent, type CanvasTurn, type PageSnippet, type Viewing } from "@/server/canvas-ai";

const fail = (message: string, status = 400) => new Response(message, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

/** 工作台 AI：一行一个 JSON 事件（状态、文字、布局、选项、跳转链接） */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("请先登录", 401);
  if (!can(user, "ai.use")) return fail("没有使用 AI 的权限", 403);
  if (!aiConfigured()) return fail("AI 还没有配置", 503);
  const body = (await request.json().catch(() => null)) as {
    message?: unknown;
    history?: unknown;
    layout?: unknown;
    active?: unknown;
    page?: unknown;
    onCanvas?: unknown;
    name?: unknown;
    narrow?: unknown;
    attachments?: unknown;
    snippet?: unknown;
    threadId?: unknown;
    viewing?: unknown;
  } | null;
  const attachments: Attachment[] = (Array.isArray(body?.attachments) ? body.attachments : [])
    .filter(
      (a): a is Attachment =>
        !!a && (((a.kind === "image" || a.kind === "video") && Array.isArray(a.frames)) || (a.kind === "file" && typeof a.fileId === "string")),
    )
    .slice(0, 20)
    .map((a) =>
      a.kind === "file"
        ? { kind: "file" as const, name: String(a.name ?? ""), frames: [], fileId: String(a.fileId).slice(0, 40) }
        : {
            kind: a.kind,
            name: String(a.name ?? ""),
            frames: a.frames.filter((f) => typeof f === "string"),
            times: Array.isArray(a.times) ? a.times.map(Number) : undefined,
            duration: Number(a.duration) || undefined,
            uploadedUrl: typeof a.uploadedUrl === "string" && a.uploadedUrl.startsWith("/api/files/") ? a.uploadedUrl.slice(0, 200) : undefined,
          },
    );
  const sn = body?.snippet as Partial<PageSnippet> | undefined;
  const snippet: PageSnippet | undefined =
    sn && typeof sn.text === "string" && sn.text.trim()
      ? { label: String(sn.label ?? ""), text: sn.text, href: typeof sn.href === "string" ? sn.href : undefined }
      : undefined;
  const vw = body?.viewing as Record<string, unknown> | undefined;
  const id = (v: unknown) => (typeof v === "string" && /^[A-Za-z0-9_-]{1,60}$/.test(v) ? v : undefined);
  const viewing: Viewing | undefined =
    vw && (id(vw.fileId) || id(vw.waMessageId) || (id(vw.mailId) && id(vw.attId)))
      ? { name: String(vw.name ?? "").slice(0, 200), fileId: id(vw.fileId), waMessageId: id(vw.waMessageId), mailId: id(vw.mailId), attId: id(vw.attId) }
      : undefined;
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (!message && !attachments.length && !snippet) return fail("请输入内容");
  const history: CanvasTurn[] = (Array.isArray(body?.history) ? body.history : [])
    .filter((m): m is CanvasTurn => !!m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && !!m.content)
    .slice(-12);

  const enc = new TextEncoder();
  const abort = new AbortController();
  // 回答发完以后，在后台看看这一轮有没有该记住、AI 却没记的
  let finished: (d: TurnDigest | null) => void = () => {};
  const digest = new Promise<TurnDigest | null>((r) => (finished = r));
  after(async () => {
    const d = await digest;
    if (d) await learnFromTurn(user, d).catch((e) => console.error("[ai-learn]", e));
  });
  const stream = new ReadableStream<Uint8Array>({
    async start(c) {
      const emit = (e: CanvasEvent) => {
        if (abort.signal.aborted) return;
        try {
          c.enqueue(enc.encode(JSON.stringify(e) + "\n"));
        } catch {
          abort.abort();
        }
      };
      const d = await runCanvasTurn(
        user,
        {
          message: message || (attachments.length ? "帮我看看这个" : "帮我看看这是什么"),
          history,
          attachments,
          snippet,
          layout: body?.layout,
          active: typeof body?.active === "string" ? body.active : undefined,
          page: typeof body?.page === "string" ? body.page : undefined,
          onCanvas: body?.onCanvas !== false,
          name: typeof body?.name === "string" ? body.name : undefined,
          narrow: body?.narrow === true,
          threadId: validThreadId(body?.threadId) ? body.threadId : undefined,
          viewing,
        },
        emit,
        abort.signal,
      ).catch(() => null);
      finished(d);
      if (!abort.signal.aborted) c.close();
    },
    cancel() {
      abort.abort();
      finished(null);
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
}
