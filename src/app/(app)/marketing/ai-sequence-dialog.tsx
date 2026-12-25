"use client";

import { useMemo, useState, useTransition } from "react";
import { Bot, LoaderCircle, Package, Search } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/native-select";
import { cn } from "@/lib/utils";
import { MAX_SEQUENCE_STEPS } from "@/lib/sequences";
import { generateSequenceStepsAction, type GenerateSequenceInput } from "./actions";

export type CatalogCategory = { id: string; name: string; count: number };
export type CatalogProduct = {
  id: string;
  sku: string;
  name: string;
  nameEn: string | null;
  model: string | null;
  categoryId: string | null;
};

export function AiSequenceDialog({
  categories,
  products,
  onApply,
}: {
  categories: CatalogCategory[];
  products: CatalogProduct[];
  onApply: (result: {
    suggestedName: string;
    steps: { delayDays: number; subject: string; body: string }[];
    enableFallback: boolean;
  }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"by_item" | "three_step">("by_item");
  const [catIds, setCatIds] = useState<Set<string>>(new Set());
  const [prodIds, setProdIds] = useState<Set<string>>(new Set());
  const [delayDays, setDelayDays] = useState(7);
  const [language, setLanguage] = useState<GenerateSequenceInput["language"]>("en");
  const [note, setNote] = useState("");
  const [enableFallback, setEnableFallback] = useState(true);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const catNameById = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);
  const filteredProducts = useMemo(() => {
    const kw = q.trim().toLowerCase();
    if (!kw) return products.slice(0, 80);
    return products
      .filter((p) => [p.name, p.nameEn, p.sku, p.model, p.categoryId ? catNameById.get(p.categoryId) : ""].join(" ").toLowerCase().includes(kw))
      .slice(0, 80);
  }, [products, q, catNameById]);

  const totalSelected = catIds.size + prodIds.size;
  const expectedCount = mode === "three_step" ? 3 : Math.min(MAX_SEQUENCE_STEPS, Math.max(totalSelected || 3, 1));

  function toggleSet(setter: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (catIds.size + prodIds.size < MAX_SEQUENCE_STEPS) next.add(id);
      return next;
    });
  }

  function generate() {
    setError(null);
    start(async () => {
      const r = await generateSequenceStepsAction({
        mode,
        categoryIds: [...catIds],
        productIds: [...prodIds],
        delayDays,
        language,
        note,
      });
      if (!r.ok) {
        setError(r.message);
        return;
      }
      onApply({ suggestedName: r.suggestedName, steps: r.steps, enableFallback });
      setOpen(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5 border-brand/40 bg-brand-soft/40 text-brand-ink hover:bg-brand-soft">
          <Bot className="size-3.5" />
          AI 按产品一键生成
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Bot className="size-4 text-brand-ink" />
            AI 按产品系列 / 型号生成多轮开发信
          </DialogTitle>
          <DialogDescription>
            勾选要推广的产品系列或具体型号，AI 自动生成每封不同主题的外贸开发信，生成后可逐封微调并实时中文对照预览。
          </DialogDescription>
        </DialogHeader>

        <div className="flex max-h-[65vh] flex-col gap-4 overflow-y-auto pr-1 text-sm">
          <div className="grid gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => setMode("by_item")}
              className={cn(
                "rounded-xl border p-3 text-left transition-colors",
                mode === "by_item" ? "border-brand bg-brand-soft/40" : "border-border hover:bg-muted/50",
              )}
            >
              <p className="font-medium">按系列 / 型号轮推（推荐）</p>
              <p className="mt-0.5 text-xs text-muted-foreground">每勾选 1 个系列或型号生成 1 封新主题，反复刷脸让客户记住我们</p>
            </button>
            <button
              type="button"
              onClick={() => setMode("three_step")}
              className={cn(
                "rounded-xl border p-3 text-left transition-colors",
                mode === "three_step" ? "border-brand bg-brand-soft/40" : "border-border hover:bg-muted/50",
              )}
            >
              <p className="font-medium">经典 3 封递进</p>
              <p className="mt-0.5 text-xs text-muted-foreground">第 1 封介绍产品 → 第 2 封新款/案例 → 第 3 封推样品/报价</p>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2">
              <span className="text-muted-foreground">每封间隔</span>
              <Input
                type="number"
                min={1}
                max={90}
                value={delayDays}
                onChange={(e) => setDelayDays(Math.max(1, Number(e.target.value) || 7))}
                className="h-8 w-16 tabular-nums"
              />
              <span className="text-muted-foreground">天</span>
            </label>
            <label className="flex items-center gap-2">
              <span className="text-muted-foreground">语种</span>
              <NativeSelect
                className="h-8 w-auto text-sm"
                value={language}
                onChange={(e) => setLanguage(e.target.value as GenerateSequenceInput["language"])}
              >
                <option value="en">英文（English）</option>
                <option value="es">西班牙语（Español）</option>
                <option value="de">德语（Deutsch）</option>
                <option value="fr">法语（Français）</option>
                <option value="ar">阿拉伯语（العربية）</option>
                <option value="ru">俄语（Русский）</option>
              </NativeSelect>
            </label>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Checkbox checked={enableFallback} onCheckedChange={(v) => setEnableFallback(!!v)} />
              同时开启「未打开每 30 天唤醒、满 12 次放弃」
            </label>
          </div>

          {categories.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-medium text-muted-foreground">按产品系列选择（已选 {catIds.size} 个）</p>
              <div className="flex flex-wrap gap-1.5">
                {categories.map((c) => {
                  const checked = catIds.has(c.id);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => toggleSet(setCatIds, c.id)}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
                        checked ? "border-brand bg-brand-soft text-brand-ink" : "border-border hover:bg-muted",
                      )}
                    >
                      <Package className="size-3" />
                      {c.name}
                      <span className="text-muted-foreground tabular-nums">({c.count})</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {products.length > 0 && (
            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-muted-foreground">
                  按具体产品 / 型号选择（已选 {prodIds.size} 个，合计上限 {MAX_SEQUENCE_STEPS} 个）
                </p>
                <div className="relative w-48">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜品名 / 型号 / SKU" className="h-7 pl-8 text-xs" />
                </div>
              </div>
              <div className="max-h-44 overflow-y-auto rounded-xl border border-border/80 divide-y divide-border/60">
                {filteredProducts.length ? (
                  filteredProducts.map((p) => {
                    const checked = prodIds.has(p.id);
                    return (
                      <label key={p.id} className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-xs hover:bg-muted/40">
                        <Checkbox checked={checked} onCheckedChange={() => toggleSet(setProdIds, p.id)} />
                        <span className="min-w-0 flex-1 truncate font-medium">{p.nameEn || p.name}</span>
                        <span className="flex shrink-0 items-center gap-2 text-muted-foreground">
                          {[p.model, p.sku, p.categoryId ? catNameById.get(p.categoryId) : null].filter(Boolean).map((v, vi) => (
                            <span key={vi}>{v}</span>
                          ))}
                        </span>
                      </label>
                    );
                  })
                ) : (
                  <p className="py-6 text-center text-xs text-muted-foreground">没有匹配的产品</p>
                )}
              </div>
            </div>
          )}

          <div>
            <p className="mb-1.5 text-xs font-medium text-muted-foreground">补充卖点 / 要求（可选）</p>
            <Textarea
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="如：强调 CE/FDA 认证、支持 OEM 贴牌、小单可试单、交期 15 天"
            />
          </div>

          {error && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>}
        </div>

        <DialogFooter className="items-center sm:justify-between">
          <span className="text-xs text-muted-foreground">
            将生成 <strong className="text-foreground">{expectedCount} 封</strong>不同主题的开发信（已选 {totalSelected} 项）
          </span>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              取消
            </Button>
            <Button type="button" onClick={generate} disabled={pending}>
              {pending ? <LoaderCircle className="size-4" /> : <Bot className="size-4" />}
              {pending ? "AI 生成中…" : `生成 ${expectedCount} 封开发信`}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
