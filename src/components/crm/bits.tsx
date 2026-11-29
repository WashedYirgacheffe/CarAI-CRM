"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Check, Copy, Star } from "@/components/icons";
import { cn } from "@/lib/utils";
import { CUSTOMER_GRADES, GRADE_META, STATUS_COLORS, countryName, normalizeGrade, type CustomerGrade } from "@/lib/crm";

export function StatusBadge({ name, color, className }: { name?: string | null; color?: string | null; className?: string }) {
  if (!name) return <span className="text-muted-foreground">—</span>;
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        STATUS_COLORS[color ?? "slate"] ?? STATUS_COLORS.slate,
        className,
      )}
    >
      {name}
    </span>
  );
}

/** 星级。传 onChange 时可点击修改（再点同一颗星清零） */
export function StarRating({
  value,
  onChange,
  size = "sm",
}: {
  value: number;
  onChange?: (v: number) => Promise<unknown> | void;
  size?: "sm" | "md";
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [optimistic, setOptimistic] = useState<number | null>(null);
  const [, start] = useTransition();
  const shown = hover ?? optimistic ?? value;
  const cls = size === "md" ? "size-4.5" : "size-3.5";
  if (!onChange) {
    return (
      <span className="inline-flex gap-0.5" aria-label={`${value} 星`}>
        {[1, 2, 3, 4, 5].map((i) => (
          <Star key={i} className={cn(cls, i <= value ? "fill-amber-400 text-amber-400" : "text-muted-foreground/30")} />
        ))}
      </span>
    );
  }
  return (
    <span className="inline-flex gap-0.5" onMouseLeave={() => setHover(null)}>
      {[1, 2, 3, 4, 5].map((i) => (
        <button
          key={i}
          type="button"
          aria-label={`${i} 星`}
          className="cursor-pointer rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          onMouseEnter={() => setHover(i)}
          onClick={() => {
            const next = i === value ? 0 : i;
            setOptimistic(next);
            start(async () => {
              await onChange(next);
              setOptimistic(null);
            });
          }}
        >
          <Star className={cn(cls, i <= shown ? "fill-amber-400 text-amber-400" : "text-muted-foreground/30")} />
        </button>
      ))}
    </span>
  );
}

export function CountryLabel({ code }: { code?: string | null }) {
  if (!code) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="whitespace-nowrap">
      <span className="mr-1 text-xs text-muted-foreground">{code}</span>
      {countryName(code)}
    </span>
  );
}

export function Tags({ tags, max = 3 }: { tags: string[]; max?: number }) {
  if (!tags.length) return null;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {tags.slice(0, max).map((t) => (
        <span key={t} className="rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">
          {t}
        </span>
      ))}
      {tags.length > max && <span className="text-xs text-muted-foreground">+{tags.length - max}</span>}
    </span>
  );
}

/** 客户等级徽章（S / A / B / C / D）。传 onChange 时可点击快速切换 */
export function GradeBadge({
  value,
  onChange,
  className,
}: {
  value?: string | null;
  onChange?: (next: CustomerGrade | null) => Promise<unknown> | void;
  className?: string;
}) {
  const [optimistic, setOptimistic] = useState<CustomerGrade | null | undefined>(undefined);
  const [, start] = useTransition();
  const current = optimistic !== undefined ? optimistic : normalizeGrade(value);

  if (!onChange) {
    if (!current) return null;
    return (
      <span
        className={cn(
          "inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] leading-none font-semibold whitespace-nowrap",
          GRADE_META[current].badge,
          className,
        )}
        title={`客户等级：${GRADE_META[current].label}`}
      >
        {current}
      </span>
    );
  }

  return (
    <span className={cn("inline-flex items-center gap-0.5", className)} role="group" aria-label="客户等级">
      {CUSTOMER_GRADES.map((g) => {
        const active = current === g;
        return (
          <button
            key={g}
            type="button"
            aria-pressed={active}
            title={active ? `取消 ${g} 级` : `设为 ${g} 级`}
            onClick={() => {
              const next = active ? null : g;
              setOptimistic(next);
              start(async () => {
                await onChange(next);
                setOptimistic(undefined);
              });
            }}
            className={cn(
              "inline-flex h-5 min-w-5 cursor-pointer items-center justify-center rounded border px-1 text-[11px] font-semibold transition-colors",
              active ? GRADE_META[g].badge : "border-transparent text-muted-foreground/60 hover:border-border hover:text-foreground",
            )}
          >
            {g}
          </button>
        );
      })}
    </span>
  );
}

/** 展会先加人、尚未补全公司名时的提示徽章 */
export function PendingCompanyBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[11px] leading-none font-medium whitespace-nowrap text-amber-800 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-300",
        className,
      )}
    >
      待补公司
    </span>
  );
}

/** 一键复制标准客户识别名 / 微信备注 */
export function CopyRemarkButton({
  text,
  label = "复制备注",
  size = "xs",
  className,
}: {
  text: string;
  label?: string;
  size?: "xs" | "icon";
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  if (!text) return null;
  const copy = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success("已复制微信备注", { description: text });
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("复制失败，请手动复制");
    }
  };
  return (
    <button
      type="button"
      onClick={copy}
      title={`复制微信备注：${text}`}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border/70 bg-background/80 text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground",
        size === "icon" ? "size-6 justify-center" : "px-2 py-0.5 text-xs",
        className,
      )}
    >
      {copied ? <Check className="size-3 text-emerald-600" /> : <Copy className="size-3" />}
      {size === "xs" && <span>{copied ? "已复制" : label}</span>}
    </button>
  );
}
