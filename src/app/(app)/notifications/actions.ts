"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/server/auth";
import { tenantDb } from "@/server/db";
import type { ActionState } from "@/lib/action";

export async function markNotificationReadAction(id: string): Promise<ActionState> {
  const user = await requireUser();
  await tenantDb(user.tenantId).notification.updateMany({
    where: { id, userId: user.id, readAt: null },
    data: { readAt: new Date() },
  });
  revalidatePath("/notifications");
  return { ok: true };
}

export async function markAllNotificationsReadAction(): Promise<ActionState> {
  const user = await requireUser();
  const { count } = await tenantDb(user.tenantId).notification.updateMany({
    where: { userId: user.id, readAt: null },
    data: { readAt: new Date() },
  });
  revalidatePath("/notifications");
  return { ok: true, message: count ? `已将 ${count} 条通知标为已读` : "没有未读通知" };
}

export async function deleteNotificationAction(id: string): Promise<ActionState> {
  const user = await requireUser();
  await tenantDb(user.tenantId).notification.deleteMany({
    where: { id, userId: user.id },
  });
  revalidatePath("/notifications");
  return { ok: true, message: "已删除" };
}

export async function clearReadNotificationsAction(): Promise<ActionState> {
  const user = await requireUser();
  const { count } = await tenantDb(user.tenantId).notification.deleteMany({
    where: { userId: user.id, readAt: { not: null } },
  });
  revalidatePath("/notifications");
  return { ok: true, message: count ? `已清理 ${count} 条已读通知` : "没有已读通知可清理" };
}
