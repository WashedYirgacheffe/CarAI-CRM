import type { Metadata } from "next";
import Link from "next/link";
import QRCode from "qrcode";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/page-header";
import { can, requirePermission } from "@/server/auth";
import { prisma } from "@/server/db";
import { WhatsappBinding } from "./whatsapp-binding";

export const metadata: Metadata = { title: "WhatsApp 绑定" };

export default async function Page() {
  const user = await requirePermission("whatsapp.use");
  const [a, ap] = await Promise.all([
    prisma.waAccount.findUnique({ where: { userId: user.id } }),
    prisma.waAutopilotConfig.findUnique({ where: { userId: user.id }, select: { enabled: true } }),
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
          <section className="flex max-w-2xl flex-wrap items-center justify-between gap-4 surface px-6 py-4">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2">
                <p className="text-sm font-medium">WhatsApp AI 托管</p>
                {ap?.enabled && (
                  <Badge variant="outline" className="border-transparent bg-ok-soft text-ok">
                    运行中
                  </Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground">学习真实聊天口吻，自动查库回复、建待办写跟进并定时总结。</p>
            </div>
            <Button asChild size="sm" variant="outline">
              <Link href="/settings/whatsapp-autopilot">托管设置</Link>
            </Button>
          </section>
        )}
      </div>
    </>
  );
}
