import { z } from "zod";
import { ingestWechatSync } from "@/server/wechat";
import { authWechatCopilotRequest, cleanWechatPeerTitle, CopilotMessageSchema } from "@/server/wechat-copilot";

const ArchiveBodySchema = z.object({
  peerName: z.string().trim().min(1).max(160),
  wechatNo: z.string().trim().max(120).optional(),
  isGroup: z.boolean().optional(),
  messages: z.array(CopilotMessageSchema).min(1).max(200),
});

/** 微信悬浮窗插件：一键将当前识别到的微信聊天记录归档同步到 CRM 微信会话与关联客户 */
export async function POST(req: Request) {
  const auth = await authWechatCopilotRequest(req, "write");
  if ("error" in auth) return auth.error;

  if (!auth.actor.canWechat) {
    return Response.json({ ok: false, error: "当前账号没有微信模块使用权限" }, { status: 403 });
  }

  const parsed = ArchiveBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ ok: false, error: "归档参数不正确" }, { status: 400 });
  }

  const { title, inferredGroup } = cleanWechatPeerTitle(parsed.data.peerName);
  const label = parsed.data.wechatNo || title || parsed.data.peerName;
  const wxKey = `copilot:${label}`;

  const now = Date.now();
  const nonSystem = parsed.data.messages.filter((m) => m.sender !== "system");
  if (nonSystem.length === 0) {
    return Response.json({ ok: false, error: "没有可归档的聊天消息" }, { status: 400 });
  }

  const res = await ingestWechatSync(
    auth.actor.tenantId,
    auth.actor.userId,
    {
      threads: [
        {
          wxKey,
          wechatNo: parsed.data.wechatNo,
          remark: title || undefined,
          name: title || parsed.data.peerName,
          isGroup: parsed.data.isGroup ?? inferredGroup,
          messages: nonSystem.map((m, idx) => ({
            fromMe: m.sender === "me",
            senderName: m.sender === "customer" ? m.senderName || title : undefined,
            type: "text",
            text: m.text,
            at: now - (nonSystem.length - idx) * 1000,
          })),
        },
      ],
    },
    auth.actor.deviceId,
  );

  return Response.json({ ok: true, archivedCount: nonSystem.length, ...res }, { headers: { "cache-control": "no-store" } });
}
