import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/server/auth";
import { prisma } from "@/server/db";
import { getVapidPublicKey } from "@/server/notifications";

const subSchema = z.object({
  endpoint: z.string().url().max(2000),
  keys: z.object({
    p256dh: z.string().min(10).max(500),
    auth: z.string().min(6).max(200),
  }),
});

/** 获取 VAPID 公钥及当前用户已订阅设备数 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "请先登录" }, { status: 401 });
  const [publicKey, count] = await Promise.all([
    getVapidPublicKey(),
    prisma.pushSubscription.count({ where: { tenantId: user.tenantId, userId: user.id } }),
  ]);
  return NextResponse.json({ publicKey, count }, { headers: { "Cache-Control": "no-store" } });
}

/** 保存当前浏览器的 Web Push 订阅 */
export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "请先登录" }, { status: 401 });
  const body = await req.json().catch(() => null);
  const parsed = subSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "订阅参数无效" }, { status: 400 });

  const ua = req.headers.get("user-agent")?.slice(0, 300) ?? null;
  await prisma.pushSubscription.upsert({
    where: { endpoint: parsed.data.endpoint },
    create: {
      tenantId: user.tenantId,
      userId: user.id,
      endpoint: parsed.data.endpoint,
      p256dh: parsed.data.keys.p256dh,
      auth: parsed.data.keys.auth,
      userAgent: ua,
    },
    update: {
      tenantId: user.tenantId,
      userId: user.id,
      p256dh: parsed.data.keys.p256dh,
      auth: parsed.data.keys.auth,
      userAgent: ua,
    },
  });

  const count = await prisma.pushSubscription.count({ where: { tenantId: user.tenantId, userId: user.id } });
  return NextResponse.json({ ok: true, count });
}

/** 取消当前浏览器的 Web Push 订阅 */
export async function DELETE(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "请先登录" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { endpoint?: string } | null;
  if (body?.endpoint) {
    await prisma.pushSubscription.deleteMany({
      where: { tenantId: user.tenantId, userId: user.id, endpoint: body.endpoint },
    });
  }
  const count = await prisma.pushSubscription.count({ where: { tenantId: user.tenantId, userId: user.id } });
  return NextResponse.json({ ok: true, count });
}
