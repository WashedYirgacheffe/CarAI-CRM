import { AiError } from "@/server/ai";
import {
  authWechatCopilotRequest,
  CopilotSuggestRequestSchema,
  generateWechatCopilotSuggestions,
} from "@/server/wechat-copilot";

/** 微信悬浮窗插件：读取实时聊天上下文 + CRM 客户/单据/产品库，返回 3 条一键可用 AI 回复建议 */
export async function POST(req: Request) {
  const auth = await authWechatCopilotRequest(req, "read");
  if ("error" in auth) return auth.error;

  if (!auth.actor.canAi) {
    return Response.json({ ok: false, error: "当前账号没有使用 AI 助手的权限（ai.use）" }, { status: 403 });
  }

  const parsed = CopilotSuggestRequestSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json(
      { ok: false, error: "请求参数格式不正确", issues: parsed.error.issues.slice(0, 4) },
      { status: 400 },
    );
  }

  try {
    const result = await generateWechatCopilotSuggestions({
      actor: auth.actor,
      input: parsed.data,
    });
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    const message = e instanceof AiError ? e.message : e instanceof Error ? e.message : "AI 回复生成失败，请稍后重试";
    const status = e instanceof AiError ? 502 : 500;
    return Response.json({ ok: false, error: message }, { status, headers: { "cache-control": "no-store" } });
  }
}
