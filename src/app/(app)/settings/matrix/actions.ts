"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/server/db";
import { can, requireUser } from "@/server/auth";
import type { ActionState } from "@/lib/action";
import { cloudConfigured } from "@/server/matrix-cloud";
import { settleReplies } from "@/server/inbox";

async function guard() {
  const user = await requireUser();
  return can(user, "matrix.manage") ? user : null;
}
const DENIED: ActionState = { ok: false, message: "没有操作权限" };

export async function setMatrixCloudAction(enabled: boolean): Promise<ActionState> {
  const user = await guard();
  if (!user) return DENIED;
  if (enabled && !cloudConfigured()) return { ok: false, message: "服务器还没有配置云端运行器，暂时不能打开" };
  await prisma.tenant.update({ where: { id: user.tenantId }, data: { matrixCloudEnabled: enabled } });
  revalidatePath("/settings/matrix");
  revalidatePath("/social/matrix");
  return { ok: true, message: enabled ? "已打开云端运行器" : "已关闭云端运行器，没有归属电脑的账号将暂停执行" };
}

/** 移除设备：令牌立即失效；结束该设备上未完成的任务，归属它的账号清空归属并重置登录状态 */
export async function revokeDeviceAction(id: string): Promise<ActionState> {
  const user = await guard();
  if (!user) return DENIED;
  const d = await prisma.matrixDevice.findFirst({ where: { id, tenantId: user.tenantId, revokedAt: null }, select: { id: true, name: true } });
  if (!d) return { ok: false, message: "设备不存在" };
  const affectedAccounts = await prisma.matrixAccount.findMany({
    where: { tenantId: user.tenantId, deviceId: d.id },
    select: { id: true },
  });
  const accIds = affectedAccounts.map((a) => a.id);
  const [, , accounts] = await prisma.$transaction([
    prisma.matrixJob.updateMany({
      where: { tenantId: user.tenantId, status: { in: ["queued", "running", "waiting"] }, accountId: { in: accIds } },
      data: { status: "failed", error: "所在电脑已被移除", finishedAt: new Date() },
    }),
    prisma.matrixDevice.update({ where: { id: d.id }, data: { revokedAt: new Date() } }),
    prisma.matrixAccount.updateMany({
      where: { tenantId: user.tenantId, deviceId: d.id },
      data: { deviceId: null, watchedAt: null },
    }),
    // 原电脑上的浏览器登录态随设备移除失效，避免界面继续虚报「已登录」
    prisma.matrixAccount.updateMany({
      where: { tenantId: user.tenantId, id: { in: accIds }, status: { in: ["active", "pending"] } },
      data: { status: "expired", statusNote: `原设备「${d.name}」已移除，需要重新登录` },
    }),
  ]);
  for (const accId of accIds) {
    await settleReplies(accId, [], "所在电脑已被移除，消息未发出", { failQueued: true }).catch(() => {});
  }
  revalidatePath("/settings/matrix");
  revalidatePath("/social/matrix");
  return { ok: true, message: accounts.count ? `已移除「${d.name}」，${accounts.count} 个账号需要在新的位置重新登录` : `已移除「${d.name}」` };
}
