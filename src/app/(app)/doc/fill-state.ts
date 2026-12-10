import type { DocAttachment } from "@/server/doc-ai";
import type {
  FillEvent,
  FillItem,
  FillMissing,
  FillModel,
  FillTable,
  FillTemplateRef,
  FillWrite,
} from "@/lib/trade-docs/fill-types";

/**
 * 直填模式的前端状态：服务端一行一行推过来的写入指令，先变成「任务」交给蜂群光标去演示，
 * 演示到哪一格，哪一格才真正显示新值；同时保存合并后的完整结果，供下一轮修改时带回服务端。
 */

export type FillTask = { id: string; kind: "cell"; ref: string; v: string; label?: string } | { id: string; kind: "row"; idx: number; cells: FillItem };

export type FillState = {
  run: number;
  template: FillTemplateRef;
  model: FillModel | null;
  phase: "reading" | "filling" | "rendering" | "done" | "error";
  statusText: string;
  /** 本轮要演示的任务（按到达顺序） */
  tasks: FillTask[];
  /** 本轮开始前的结果：演示到之前先显示旧值 */
  base: { writes: Record<string, string>; table: FillTable | null; items: FillItem[] };
  /** 合并后的最新结果（上一轮 + 本轮） */
  writes: FillWrite[];
  table: FillTable | null;
  items: FillItem[];
  /** 本轮是否重新声明了明细（是的话旧明细不再显示） */
  tableInRun: boolean;
  missing: FillMissing[];
  summary: string;
  file: { key: string; name: string; format: "xlsx" | "docx" } | null;
  error: string | null;
  streamDone: boolean;
  /** 本轮用到的数据文件，下一轮修改时继续带上 */
  data: DocAttachment[];
};

export type FillAction =
  | { type: "start"; template: FillTemplateRef; data: DocAttachment[]; continueFrom: boolean }
  | { type: "event"; e: FillEvent }
  | { type: "fail"; message: string }
  | { type: "close" };

export function fillReducer(s: FillState | null, a: FillAction): FillState | null {
  if (a.type === "close") return null;
  if (a.type === "start") {
    const keep = a.continueFrom && s && s.template.key === a.template.key;
    const writes = keep ? s.writes : [];
    return {
      run: (s?.run ?? 0) + 1,
      template: a.template,
      model: keep ? s.model : null,
      phase: "reading",
      statusText: keep ? "正在按你的要求修改" : "正在读取模板",
      tasks: [],
      base: { writes: Object.fromEntries(writes.map((w) => [w.ref, w.v])), table: keep ? s.table : null, items: keep ? s.items : [] },
      writes,
      table: keep ? s.table : null,
      items: keep ? s.items : [],
      tableInRun: false,
      missing: [],
      summary: "",
      file: keep ? s.file : null,
      error: null,
      streamDone: false,
      data: a.data.length ? a.data : keep ? s.data : [],
    };
  }
  if (!s) return s;
  if (a.type === "fail") return { ...s, phase: "error", error: a.message, streamDone: true };
  const e = a.e;
  switch (e.t) {
    case "status":
      return { ...s, statusText: e.text, phase: s.phase === "reading" && /填写/.test(e.text) ? "filling" : /生成文件/.test(e.text) ? "rendering" : s.phase };
    case "model":
      return { ...s, model: e.model, template: e.template };
    case "reset":
      return {
        ...s,
        base: { writes: {}, table: null, items: [] },
        writes: [],
        table: null,
        items: [],
        tasks: [],
        tableInRun: false,
        missing: [],
      };
    case "write": {
      const writes = [...s.writes.filter((w) => w.ref !== e.ref), { ref: e.ref, v: e.v, ...(e.label ? { label: e.label } : {}) }];
      return {
        ...s,
        phase: s.phase === "reading" ? "filling" : s.phase,
        writes,
        tasks: [...s.tasks, { id: `${s.run}:${s.tasks.length}`, kind: "cell", ref: e.ref, v: e.v, label: e.label }],
      };
    }
    case "table":
      return { ...s, table: e.table, items: [], tableInRun: true };
    case "item": {
      const items = [...s.items];
      items[e.idx] = e.cells;
      return {
        ...s,
        phase: s.phase === "reading" ? "filling" : s.phase,
        items,
        tasks: [...s.tasks, { id: `${s.run}:${s.tasks.length}`, kind: "row", idx: e.idx, cells: e.cells }],
      };
    }
    case "items":
      return { ...s, items: e.items };
    case "missing":
      return { ...s, missing: e.items };
    case "text":
      return { ...s, summary: s.summary + e.text };
    case "file":
      return {
        ...s,
        file: { key: e.key, name: e.name, format: e.format },
        writes: e.writes,
        table: e.table,
        items: e.items,
        phase: "done",
        statusText: "已生成文件",
      };
    case "error":
      return { ...s, phase: "error", error: e.message };
    case "done":
      return { ...s, streamDone: true, phase: s.phase === "error" ? "error" : s.file ? "done" : s.phase === "rendering" ? "done" : s.phase };
  }
  return s;
}

export function fillFileUrl(file: { key: string; name: string }, as?: "pdf", inline?: boolean) {
  return `/api/ai/doc/fill/file?key=${encodeURIComponent(file.key)}&name=${encodeURIComponent(file.name)}${as ? `&as=${as}` : ""}${inline ? "&inline=1" : ""}`;
}
