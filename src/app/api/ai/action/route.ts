import { getCurrentUser } from "@/server/auth";
import { runAiActionAction } from "@/app/(app)/dashboard/ai-actions";
import { isAiActionKind } from "@/lib/ai-actions";

/**
 * 稳定的 AI 卡片执行接口（POST /api/ai/action）。
 * 相比直接调 Next.js Server Action，路由 URL 不会随重新构建变化，
 * 避免发版更新后未刷新页面的浏览器标签因 Server Action ID 失效而报「执行失败，请重试」。
 */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ ok: false, message: "登录已过期，请刷新页面重新登录" }, { status: 401 });
  if (user.apiToken) {
    return Response.json({ ok: false, message: "开放访问令牌请通过 /api/v1/action 调用并完成安全校验" }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as { kind?: unknown; params?: unknown } | null;
  if (!body || !isAiActionKind(body.kind)) {
    return Response.json({ ok: false, message: "未知操作类型" }, { status: 400 });
  }
  const rawParams = body.params && typeof body.params === "object" ? (body.params as Record<string, unknown>) : {};
  const params = Object.fromEntries(
    Object.entries(rawParams).map(([k, v]) => [k, v == null ? "" : typeof v === "string" ? v : String(v)]),
  );

  try {
    const result = await runAiActionAction(body.kind, params);
    return Response.json(result);
  } catch (e) {
    console.error("[ai-action]", body.kind, e);
    const msg = e instanceof Error && e.message ? e.message : "服务器处理失败，请重试";
    return Response.json({ ok: false, message: msg.slice(0, 200) }, { status: 500 });
  }
}
