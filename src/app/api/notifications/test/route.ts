import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth";
import { createNotification } from "@/server/notifications";

/** 发送一条测试站内通知 + 浏览器后台推送 */
export async function POST() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  const res = await createNotification({
    tenantId: user.tenantId,
    userId: user.id,
    type: "system",
    title: "测试通知：浏览器后台推送已连通",
    body: "即使关闭 CRM 页面，客户激活、跟进提醒和审批通知也会通过浏览器系统通知送达。",
    link: "/notifications",
  });

  return NextResponse.json({
    ok: true,
    notificationId: res?.id ?? null,
    pushed: res?.pushed ?? 0,
    total: res?.total ?? 0,
  });
}
