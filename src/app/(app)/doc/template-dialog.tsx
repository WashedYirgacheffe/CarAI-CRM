"use client";

import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Check, FileSpreadsheet, FileText, LoaderCircle, Plus, RefreshCw, Trash2, Upload } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { DOC_TYPES, FIELDS, FIELD_KEYS, ITEM_COLS, TEMPLATES, type DocType } from "@/lib/trade-docs/schema";
import {
  SPECIAL_FIELD_LABELS,
  type CellMapping,
  type DocxTargetMapping,
  type MappedFieldKey,
  type SpecialFieldKey,
  type TemplateMapping,
  type TradeDocTemplateSummary,
} from "@/lib/trade-docs/template-types";
import { cn } from "@/lib/utils";

const ALL_FIELD_OPTIONS: { key: MappedFieldKey; label: string; group: string }[] = [
  ...FIELD_KEYS.map((k) => ({ key: k as MappedFieldKey, label: FIELDS[k].label, group: "单据字段" })),
  ...(Object.keys(SPECIAL_FIELD_LABELS) as SpecialFieldKey[]).map((k) => ({
    key: k as MappedFieldKey,
    label: SPECIAL_FIELD_LABELS[k],
    group: "汇总与组合",
  })),
];

const DOC_TYPE_OPTIONS: { value: DocType | "multi"; label: string }[] = [
  ...DOC_TYPES.map((t) => ({ value: t, label: `${TEMPLATES[t].name}（${TEMPLATES[t].short}）` })),
  { value: "multi", label: "多工作表整套模板（如 CI+PL+证明）" },
];

const ITEM_FIELD_LABELS: Record<string, string> = {
  ...ITEM_COLS,
  lineNo: "序号",
  lineAmount: "行金额",
  fullDesc: "完整品名+规格",
};

function labelOfDocType(t: DocType | "multi") {
  return t === "multi" ? "整套多表" : TEMPLATES[t].short;
}

/** 单个模板的映射核对与微调编辑器（通过 key={active.id} 在切换模板时自然重置，避免 useEffect 同步 setState） */
function TemplateMappingEditor({
  active,
  onTemplatesChange,
  onUseTemplate,
}: {
  active: TradeDocTemplateSummary;
  onTemplatesChange: (list: TradeDocTemplateSummary[]) => void;
  onUseTemplate: (id: string, name: string) => void;
}) {
  const [draftName, setDraftName] = useState(active.name);
  const [draftType, setDraftType] = useState<DocType | "multi">(active.docType);
  const [draftSheet, setDraftSheet] = useState(active.sheetName ?? active.sheets[0]?.name ?? "");
  const [draftMapping, setDraftMapping] = useState<TemplateMapping>(active.mapping);
  const [newCellRef, setNewCellRef] = useState("");
  const [newCellField, setNewCellField] = useState<MappedFieldKey>("no");
  const [saving, setSaving] = useState(false);
  const [reanalyzing, setReanalyzing] = useState(false);

  async function saveMapping() {
    setSaving(true);
    try {
      const res = await fetch(`/api/trade-docs/templates/${active.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: draftName, docType: draftType, sheetName: draftSheet || null, mapping: draftMapping }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; templates?: TradeDocTemplateSummary[] };
      if (!res.ok) throw new Error(json.error || "保存失败");
      if (json.templates) onTemplatesChange(json.templates);
      toast.success("模板映射已保存");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function reanalyze() {
    setReanalyzing(true);
    try {
      const res = await fetch(`/api/trade-docs/templates/${active.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reanalyze: true, docType: draftType, sheetName: draftSheet || null }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        template?: TradeDocTemplateSummary;
        templates?: TradeDocTemplateSummary[];
      };
      if (!res.ok || !json.template) throw new Error(json.error || "识别失败");
      if (json.templates) onTemplatesChange(json.templates);
      setDraftMapping(json.template.mapping);
      toast.success("AI 已重新识别模板字段");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "识别失败");
    } finally {
      setReanalyzing(false);
    }
  }

  function updateCell(idx: number, patch: Partial<CellMapping>) {
    setDraftMapping((m) => ({
      ...m,
      cells: (m.cells ?? []).map((c, i) =>
        i === idx
          ? { ...c, ...patch, ...(patch.field && patch.field !== c.field ? { pattern: undefined } : {}) }
          : c,
      ),
    }));
  }

  function removeCell(idx: number) {
    setDraftMapping((m) => ({ ...m, cells: (m.cells ?? []).filter((_, i) => i !== idx) }));
  }

  function addManualCell() {
    const ref = newCellRef.trim().toUpperCase();
    if (!/^[A-Z]+\d+$/.test(ref)) {
      toast.error("请输入合法单元格坐标，例如 F4、B8");
      return;
    }
    const sheet = draftSheet || active.sheets[0]?.name || "Sheet1";
    const fLabel = ALL_FIELD_OPTIONS.find((x) => x.key === newCellField)?.label ?? newCellField;
    setDraftMapping((m) => ({
      ...m,
      cells: [...(m.cells ?? []), { sheet, ref, field: newCellField, valueType: "string", label: fLabel }],
    }));
    setNewCellRef("");
  }

  function updateDocxTarget(idx: number, patch: Partial<DocxTargetMapping>) {
    setDraftMapping((m) => ({
      ...m,
      docxTargets: (m.docxTargets ?? []).map((t, i) =>
        i === idx
          ? { ...t, ...patch, ...(patch.field && patch.field !== t.field ? { pattern: undefined } : {}) }
          : t,
      ),
    }));
  }

  function removeDocxTarget(idx: number) {
    setDraftMapping((m) => ({ ...m, docxTargets: (m.docxTargets ?? []).filter((_, i) => i !== idx) }));
  }

  const cells = draftMapping.cells ?? [];
  const itemsTables = draftMapping.itemsTables ?? [];
  const docxTargets = draftMapping.docxTargets ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Input value={draftName} onChange={(e) => setDraftName(e.target.value)} className="h-8 max-w-xs text-[13px] font-medium" />
        <select
          aria-label="适用单据类型"
          value={draftType}
          onChange={(e) => setDraftType(e.target.value as DocType | "multi")}
          className="h-8 rounded-lg border border-line2 bg-card px-2 text-[12.5px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {DOC_TYPE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        {active.fileFormat === "xlsx" && active.sheets.length > 1 && (
          <select
            aria-label="适用工作表"
            value={draftSheet}
            onChange={(e) => setDraftSheet(e.target.value)}
            className="h-8 rounded-lg border border-line2 bg-card px-2 text-[12.5px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="">全部工作表（多表整套）</option>
            {active.sheets.map((s) => (
              <option key={s.name} value={s.name}>
                工作表：{s.name}（{s.nonEmptyCells} 格{s.hasImages ? " · 含印章/图" : ""}）
              </option>
            ))}
          </select>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <Button type="button" size="sm" variant="outline" disabled={reanalyzing} onClick={() => void reanalyze()}>
            {reanalyzing ? <LoaderCircle className="size-3.5" /> : <RefreshCw className="size-3.5" />}
            重新识别
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => void saveMapping()}>
            {saving ? "保存中…" : "保存映射"}
          </Button>
          <Button type="button" size="sm" variant="brand" onClick={() => onUseTemplate(active.id, draftName || active.name)}>
            选用此模板
          </Button>
        </div>
      </div>

      {draftMapping.summary && (
        <div className="rounded-xl border border-brand/20 bg-brand-soft/40 px-3 py-2 text-[12.5px] text-foreground">
          <span className="font-medium text-brand">AI 识别结果：</span>
          {draftMapping.summary}
        </div>
      )}

      {active.fileFormat === "xlsx" ? (
        <>
          {itemsTables.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[12px] font-medium text-muted-foreground">已识别的产品明细循环行（导出时自动按实际行数扩展并保留公式与红章位置）</p>
              {itemsTables.map((tb, idx) => (
                <div key={idx} className="rounded-xl border border-line bg-muted/25 p-2.5 text-[12px]">
                  <p className="font-medium">
                    工作表「{tb.sheet}」· 第 {tb.startRow} 行起（模板样本共 {tb.sampleRowCount} 行）
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {tb.columns.map((c, ci) => (
                      <span key={ci} className="rounded-md border border-line bg-card px-2 py-0.5 text-[11.5px]">
                        列 <b>{c.col}</b> → {ITEM_FIELD_LABELS[c.itemField] ?? c.itemField}
                        {c.preserveFormula ? "（保留原公式）" : ""}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-[12px] font-medium text-muted-foreground">动态单元格映射（共 {cells.length} 项）</p>
              <div className="flex items-center gap-1.5">
                <Input
                  value={newCellRef}
                  onChange={(e) => setNewCellRef(e.target.value)}
                  placeholder="新增坐标如 F4"
                  className="h-7 w-28 px-2 text-[12px] uppercase"
                />
                <select
                  value={newCellField}
                  onChange={(e) => setNewCellField(e.target.value as MappedFieldKey)}
                  className="h-7 max-w-40 rounded-md border border-line2 bg-card px-1.5 text-[12px]"
                >
                  {ALL_FIELD_OPTIONS.map((o) => (
                    <option key={o.key} value={o.key}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <Button type="button" size="xs" variant="outline" onClick={addManualCell}>
                  <Plus className="size-3" /> 加一格
                </Button>
              </div>
            </div>
            <div className="divide-y divide-line rounded-xl border border-line">
              {cells.length === 0 && <p className="p-4 text-center text-[12px] text-muted-foreground">暂无单元格映射，可点「重新识别」或右上角手动添加。</p>}
              {cells.map((c, i) => (
                <div key={`${c.sheet}-${c.ref}-${i}`} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[12.5px]">
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[11.5px] font-medium">
                    {active.sheets.length > 1 ? `${c.sheet}!` : ""}
                    {c.ref}
                  </span>
                  <select
                    value={c.field}
                    onChange={(e) => updateCell(i, { field: e.target.value as MappedFieldKey })}
                    className="h-7 rounded-md border border-line2 bg-card px-2 text-[12px]"
                  >
                    {ALL_FIELD_OPTIONS.map((o) => (
                      <option key={o.key} value={o.key}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  <span className="min-w-0 flex-1 truncate text-[11.5px] text-muted-foreground" title={c.sample || c.label}>
                    {c.label ? `${c.label} · ` : ""}
                    {c.sample ? `原样本：${c.sample}` : ""}
                  </span>
                  <button type="button" onClick={() => removeCell(i)} className="rounded p-1 text-muted-foreground hover:text-destructive" title="移除此映射">
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </>
      ) : (
        <div className="space-y-2">
          <p className="text-[12px] font-medium text-muted-foreground">Word 动态段落 / 表格单元格映射（共 {docxTargets.length} 项）</p>
          <div className="divide-y divide-line rounded-xl border border-line">
            {docxTargets.length === 0 && <p className="p-4 text-center text-[12px] text-muted-foreground">暂无 Word 字段映射，可点「重新识别」。</p>}
            {docxTargets.map((tg, i) => (
              <div key={`${tg.loc}-${i}`} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[12.5px]">
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">{tg.loc}</span>
                <select
                  value={tg.field}
                  onChange={(e) => updateDocxTarget(i, { field: e.target.value as MappedFieldKey })}
                  className="h-7 rounded-md border border-line2 bg-card px-2 text-[12px]"
                >
                  {ALL_FIELD_OPTIONS.map((o) => (
                    <option key={o.key} value={o.key}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <span className="min-w-0 flex-1 truncate text-[11.5px] text-muted-foreground" title={tg.sample || tg.label}>
                  {tg.label ? `${tg.label} · ` : ""}
                  {tg.sample ? `原样本：${tg.sample}` : ""}
                </span>
                <button type="button" onClick={() => removeDocxTarget(i)} className="rounded p-1 text-muted-foreground hover:text-destructive" title="移除">
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * 企业自定义模板管理弹窗：
 * 直接上传公司原版 Excel（.xlsx）或 Word（.docx）样本，无需任何占位符语法，由车车 AI 自动识别字段映射并支持可视化核对与微调。
 */
export function TemplateDialog({
  open,
  onOpenChange,
  currentDocType,
  selectedId,
  templates,
  onTemplatesChange,
  onSelectTemplate,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  currentDocType: DocType | null;
  selectedId: string | null;
  templates: TradeDocTemplateSummary[];
  onTemplatesChange: (list: TradeDocTemplateSummary[]) => void;
  onSelectTemplate: (id: string | null) => void;
}) {
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [pickedUploadType, setPickedUploadType] = useState<DocType | "multi" | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadName, setUploadName] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const uploadType = pickedUploadType ?? currentDocType ?? "pi";
  const activeId = useMemo(() => {
    if (pickedId && templates.some((t) => t.id === pickedId)) return pickedId;
    if (selectedId && templates.some((t) => t.id === selectedId)) return selectedId;
    return templates[0]?.id ?? null;
  }, [pickedId, selectedId, templates]);
  const active = useMemo(() => templates.find((t) => t.id === activeId) ?? null, [templates, activeId]);

  async function handleUpload(file: File) {
    setUploading(true);
    try {
      const fd = new FormData();
      fd.set("file", file);
      fd.set("docType", uploadType);
      fd.set("name", uploadName.trim() || file.name.replace(/\.(xlsx|xls|docx|doc)$/i, ""));
      const res = await fetch("/api/trade-docs/templates", { method: "POST", body: fd });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        template?: TradeDocTemplateSummary;
        templates?: TradeDocTemplateSummary[];
      };
      if (!res.ok || !json.template) throw new Error(json.error || "模板上传解析失败");
      if (json.templates) onTemplatesChange(json.templates);
      setPickedId(json.template.id);
      setUploadName("");
      toast.success(`已上传「${json.template.name}」，AI 已自动识别字段映射`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "上传失败");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function removeTemplate(id: string) {
    try {
      const res = await fetch(`/api/trade-docs/templates/${id}`, { method: "DELETE" });
      const json = (await res.json().catch(() => ({}))) as { templates?: TradeDocTemplateSummary[] };
      if (!res.ok) throw new Error("删除失败");
      if (json.templates) onTemplatesChange(json.templates);
      if (selectedId === id) onSelectTemplate(null);
      if (pickedId === id) setPickedId(json.templates?.[0]?.id ?? null);
      toast.success("已删除模板");
    } catch {
      toast.error("删除失败，请重试");
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] w-[94vw] max-w-4xl sm:max-w-4xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b border-line px-5 py-4">
          <DialogTitle className="flex items-center gap-2 text-[16px]">
            <FileSpreadsheet className="size-4 text-brand" />
            企业自定义原版模板（Excel / Word）
          </DialogTitle>
          <DialogDescription className="text-[12.5px]">
            直接上传公司正在用的原版 .xlsx / .docx 文件，无需手写任何占位符。AI 自动识别动态字段位置，导出时 100% 保留原文件字体、边框、公式与红章签名。
          </DialogDescription>
        </DialogHeader>

        {/* 上传栏 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-line bg-muted/35 px-5 py-3">
          <Input
            value={uploadName}
            onChange={(e) => setUploadName(e.target.value)}
            placeholder="模板名称（留空则用文件名）"
            className="h-8 w-52 bg-card text-[13px]"
          />
          <select
            value={uploadType}
            onChange={(e) => setPickedUploadType(e.target.value as DocType | "multi")}
            className="h-8 rounded-lg border border-line2 bg-card px-2.5 text-[13px] outline-none"
          >
            {DOC_TYPE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.docx,.doc"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleUpload(f);
            }}
          />
          <Button type="button" size="sm" variant="brand" disabled={uploading} onClick={() => fileRef.current?.click()}>
            {uploading ? <LoaderCircle className="size-3.5" /> : <Upload className="size-3.5" />}
            {uploading ? "AI 正在解析模板…" : "上传原版模板并自动识别"}
          </Button>
          <span className="ml-auto text-[11.5px] text-muted-foreground">推荐 .xlsx / .docx，原件红章与公式自动保留</span>
        </div>

        {/* 主体左右两栏 */}
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden md:grid-cols-[240px_1fr]">
          {/* 左：模板列表 */}
          <aside className="overflow-y-auto border-b border-line p-2.5 md:border-r md:border-b-0">
            <button
              type="button"
              onClick={() => {
                onSelectTemplate(null);
                onOpenChange(false);
              }}
              className={cn(
                "mb-2 flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-left text-[13px] font-medium transition-colors",
                selectedId === null ? "border-brand bg-brand-soft/60 text-brand" : "border-line hover:bg-muted/60",
              )}
            >
              <FileText className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">内置 1:1 精修模板</span>
              {selectedId === null && <Check className="size-3.5 shrink-0" />}
            </button>
            <p className="px-2 pt-1 pb-1.5 text-[11px] text-muted-foreground">已上传的企业原版模板（{templates.length}）</p>
            {templates.length === 0 ? (
              <p className="px-2 py-4 text-center text-[12px] text-muted-foreground">还没有上传过公司模板，点上方按钮直接传一份原版 .xlsx 或 .docx 试试。</p>
            ) : (
              <div className="space-y-1">
                {templates.map((t) => (
                  <div
                    key={t.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setPickedId(t.id)}
                    onKeyDown={(e) => e.key === "Enter" && setPickedId(t.id)}
                    className={cn(
                      "group flex cursor-pointer items-center gap-2 rounded-xl px-2.5 py-2 text-left transition-colors",
                      activeId === t.id ? "bg-accent" : "hover:bg-muted/50",
                    )}
                  >
                    {t.fileFormat === "xlsx" ? (
                      <FileSpreadsheet className="size-4 shrink-0 text-ok" />
                    ) : (
                      <FileText className="size-4 shrink-0 text-brand" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium">{t.name}</p>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {labelOfDocType(t.docType)} · .{t.fileFormat}
                        {selectedId === t.id ? " · 当前使用" : ""}
                      </p>
                    </div>
                    <button
                      type="button"
                      title="删除模板"
                      onClick={(e) => {
                        e.stopPropagation();
                        void removeTemplate(t.id);
                      }}
                      className="rounded p-1 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-destructive"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </aside>

          {/* 右：AI 识别结果与可视化微调 */}
          <div className="min-h-0 overflow-y-auto p-4">
            {!active ? (
              <div className="flex h-full flex-col items-center justify-center py-12 text-center text-muted-foreground">
                <Upload className="size-7 opacity-40" />
                <p className="mt-2 text-[13.5px] font-medium text-foreground">在上方上传公司原版 Excel / Word 模板</p>
                <p className="mt-1 max-w-sm text-[12px]">上传后 AI 会自动找到发票号、买方、明细行、合计公式的位置，你可以在这里核对微调，导出时保持 100% 原样。</p>
              </div>
            ) : (
              <TemplateMappingEditor
                key={active.id}
                active={active}
                onTemplatesChange={onTemplatesChange}
                onUseTemplate={(id, name) => {
                  onSelectTemplate(id);
                  onOpenChange(false);
                  toast.success(`已切换为企业模板「${name}」`);
                }}
              />
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
