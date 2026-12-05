import { can, getCurrentUser } from "@/server/auth";
import { issueVoiceSession, VoiceConfigError } from "@/server/ai-voice";

const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });

/** 签发火山引擎豆包实时流式语音识别的短效 WebSocket 会话（浏览器直连，不暴露 Access Token） */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return json({ error: "请先登录" }, 401);
  if (!can(user, "ai.use")) return json({ error: "没有使用 AI 的权限" }, 403);

  const body = (await request.json().catch(() => null)) as { refresh?: unknown } | null;
  try {
    const session = await issueVoiceSession(user.id, { refresh: body?.refresh === true });
    return json(session);
  } catch (e) {
    if (e instanceof VoiceConfigError) {
      return json({ error: e.message }, e.status);
    }
    console.error("[api/ai/voice-token]", e);
    return json({ error: "语音服务暂时不可用，请稍后重试" }, 500);
  }
}
