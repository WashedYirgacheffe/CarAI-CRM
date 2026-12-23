/** web 进程启动时执行一次：起上游 AI 模型每日同步 + 社媒矩阵的定时任务 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // 上游 AI 模型每日固定时间自动同步（开发和生产均生效，可通过 AI_MODEL_AUTO_SYNC=0 关闭）
  const { startAiModelScheduler } = await import("@/server/ai-model");
  startAiModelScheduler();

  if (process.env.NODE_ENV !== "production" && process.env.MATRIX_SCHEDULER !== "1") return;
  if (process.env.MATRIX_SCHEDULER === "0") return;
  const { startMatrixScheduler } = await import("@/server/matrix-schedule");
  startMatrixScheduler();
}
