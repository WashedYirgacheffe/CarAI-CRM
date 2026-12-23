"use client";

import type { ActionResult } from "@/lib/ai-actions";

const TRANSIENT_STATUS = new Set([502, 503, 504]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * 统一的 AI 卡片执行客户端：走稳定的 POST /api/ai/action，
 * 不受发版后 Next.js Server Action ID 变更影响，遇到发版瞬间 502/503 自动重试一次并返回明确错误信息。
 */
export async function executeAiAction(kind: string, params: Record<string, string>): Promise<ActionResult> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch("/api/ai/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ kind, params }),
      });
      if (TRANSIENT_STATUS.has(res.status) && attempt === 0) {
        await sleep(1500);
        continue;
      }
      const data = (await res.json().catch(() => null)) as ActionResult | null;
      if (data && typeof data.ok === "boolean") return data;
      if (res.status === 401) return { ok: false, message: "登录已过期，请刷新页面重新登录" };
      if (TRANSIENT_STATUS.has(res.status)) return { ok: false, message: "系统刚刚更新重启，请 2 秒后重试" };
      return { ok: false, message: `执行失败（HTTP ${res.status}），请重试` };
    } catch {
      if (attempt === 0) {
        await sleep(1200);
        continue;
      }
      return { ok: false, message: "网络连接中断，请检查网络或刷新页面后重试" };
    }
  }
  return { ok: false, message: "执行失败，请重试" };
}
