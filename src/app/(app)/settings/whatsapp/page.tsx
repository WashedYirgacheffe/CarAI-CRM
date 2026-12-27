import type { Metadata } from "next";
import Link from "next/link";
import QRCode from "qrcode";
import { Bot } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/page-header";
import { can, requirePermission } from "@/server/auth";
import { prisma } from "@/server/db";
import { WhatsappBinding } from "./whatsapp-binding";

export const metadata: Metadata = { title: "WhatsApp 绑定" };

export default async function Page() {
  const user = await requirePermission("whatsapp.use");
  const [a, ap] = await Promise.all([
    prisma.waAccount.findUnique({ where: { userId: user.id } }),
    prisma.waAutopilotConfig.findUnique({ where: { userId: user.id }, select: { enabled: true, learnedSampleCount: true } }),
  ]);
  const qr = a?.status === "CONNECTING" && a.qr ? await QRCode.toDataURL(a.qr, { margin: 1, width: 264 }) : null;
  return (
    <>
      <PageHeader title="WhatsApp 绑定" description="扫码或输入配对码登录，聊天记录自动关联客户" />
      <div className="space-y-4">
        <WhatsappBinding
          account={
            a
              ? {
                  status: a.status,
                  enabled: a.enabled,
                  phone: a.phone,
                  name: a.name,
                  lastError: a.lastError,
                  connectedAt: a.connectedAt?.toISOString() ?? null,
                  pairPhone: a.pairPhone,
                  pairCode: a.status === "CONNECTING" ? a.pairCode : null,
                }
              : null
          }
          qr={qr}
          tz={user.timezone}
        />

        {can(user, "ai.use") && (
          <Card className="max-w-2xl">
            <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-5">
              <div className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Bot className="size-5" />
                </span>
                <div>
                  <div className="flex items-center gap-2">
                    <p className="font-medium">WhatsApp AI 全自动托管</p>
                    <Badge
                      variant="outline"
                      className={ap?.enabled ? "border-emerald-200 bg-emerald-50 text-emerald-700" : ""}
                    >
                      {ap?.enabled ? "托管运行中" : "未开启"}
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    学习你的真实聊天口吻（自动过滤系统与 AI 消息），自动查库回复、建待办写跟进并定时推送日报。
                  </p>
                </div>
              </div>
              <Button asChild size="sm" variant="outline">
                <Link href="/settings/whatsapp-autopilot">进入托管设置</Link>
              </Button>
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}
