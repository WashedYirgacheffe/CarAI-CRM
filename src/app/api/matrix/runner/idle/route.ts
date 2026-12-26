import { after } from "next/server";
import { prisma } from "@/server/db";
import { runnerAuth } from "@/server/matrix";
import { cloudEnabledFor, cloudRunnerId, stopCloudRunner } from "@/server/matrix-cloud";

/**
 * 云端运行器空闲、准备退出时调用。仅接受云端运行器令牌（mrc_）。
 * 还有运行中或排队中的云端任务（含关闭云端后待执行的 export 迁出任务）就让它留下（stay），
 * 否则删掉心跳记录（之后有任务会重新拉起）并停掉 Sandbox。
 */
export async function POST(req: Request) {
  const auth = await runnerAuth(req);
  if (!auth || auth.kind !== "cloud") return Response.json({ error: "令牌无效" }, { status: 401 });
  const { tenantId } = auth;
  const runnerId = cloudRunnerId(tenantId);
  const active = await prisma.matrixJob.count({
    where: { tenantId, runner: runnerId, status: { in: ["running", "waiting"] } },
  });
  if (active) return Response.json({ stay: true });

  const cloudOn = await cloudEnabledFor(tenantId);
  const queued = await prisma.matrixJob.count({
    where: {
      tenantId,
      status: "queued",
      account: { deviceId: null },
      ...(cloudOn ? {} : { kind: "export" }),
    },
  });
  if (queued) return Response.json({ stay: true });
  await prisma.matrixRunner.deleteMany({ where: { id: runnerId, tenantId } });
  after(async () => {
    // 等运行器进程退出后再停机
    await new Promise((r) => setTimeout(r, 3000));
    await stopCloudRunner(tenantId);
  });
  return Response.json({ stay: false });
}
