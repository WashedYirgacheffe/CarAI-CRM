"use client";

import { useRouter } from "next/navigation";
import { ChevronRight } from "@/components/icons";
import { TableCell, TableHead, TableRow } from "@/components/ui/table";
import { setHero, type Hero } from "@/lib/nav-hero";
import { cn } from "@/lib/utils";

const INTERACTIVE = "a, button, input, select, textarea, summary, [role='button'], [role='checkbox'], [role='menuitem'], [data-no-row-click]";

/**
 * 整行可点击表格行：
 * - 点击行内非交互区域即可跳转（支持 ⌘/Ctrl 新标签打开、划选文字不误触发）
 * - 保留行内语义化 <Link> 以兼容右键 / 键盘 / 辅助技术
 * - 搭配 <RowChevronCell /> 在悬停前即提供可见可点击提示
 */
export function ClickableTableRow({
  href,
  hero,
  className,
  onClick,
  children,
  ...props
}: React.ComponentProps<typeof TableRow> & {
  href: string;
  hero?: Hero;
}) {
  const router = useRouter();
  return (
    <TableRow
      className={cn("group/row cursor-pointer", className)}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest(INTERACTIVE)) return;
        if (window.getSelection()?.toString()) return;
        if (e.metaKey || e.ctrlKey) {
          window.open(href, "_blank", "noopener,noreferrer");
          return;
        }
        if (hero) setHero(hero, "all", e.currentTarget);
        router.push(href);
      }}
      {...props}
    >
      {children}
    </TableRow>
  );
}

/** 表格行末的占位列头（配合 RowChevronCell） */
export function RowChevronHead({ className }: { className?: string }) {
  return <TableHead className={cn("w-8 px-1 last:pr-3", className)} aria-label="详情" />;
}

/** 表格行末始终可见的右箭头提示，悬停时微移加深 */
export function RowChevronCell({ className }: { className?: string }) {
  return (
    <TableCell className={cn("w-8 px-1 text-right last:pr-3", className)}>
      <ChevronRight
        aria-hidden
        className="inline-block size-4 text-muted-foreground/45 transition-all group-hover/row:translate-x-0.5 group-hover/row:text-foreground"
      />
    </TableCell>
  );
}
