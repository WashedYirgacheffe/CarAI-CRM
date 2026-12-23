"use client";

import { useState } from "react";
import { avatarInitial, findAvatarPreset } from "@/lib/avatar";
import { cn } from "@/lib/utils";

const SIZE_CLS = {
  xs: "size-6 text-[11px]",
  sm: "size-8 text-xs",
  md: "size-10 text-sm",
  lg: "size-14 text-2xl",
  xl: "size-20 text-3xl",
} as const;

export function EntityAvatar({
  src,
  name,
  shape = "circle",
  size = "sm",
  className,
}: {
  src?: string | null;
  name?: string | null;
  shape?: "circle" | "rounded";
  size?: keyof typeof SIZE_CLS;
  className?: string;
}) {
  const [broken, setBroken] = useState(false);
  const preset = findAvatarPreset(src);
  const showImage = !!src && !preset && !broken;
  const radius = shape === "circle" ? "rounded-full" : size === "lg" || size === "xl" ? "rounded-2xl" : "rounded-lg";

  return (
    <span
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden font-medium select-none",
        SIZE_CLS[size],
        radius,
        !showImage && !preset && "bg-brand-soft text-brand-ink",
        showImage && "border border-border/60 bg-muted",
        className,
      )}
      style={preset ? { background: preset.bg, color: preset.fg } : undefined}
    >
      {showImage ? (
        // eslint-disable-next-line @next/next/no-img-element -- 头像走站内鉴权接口
        <img
          src={src!}
          alt={name ?? ""}
          className="size-full object-cover"
          onError={() => setBroken(true)}
        />
      ) : (
        <span className={cn(size === "lg" || size === "xl" ? "font-brand" : "")}>{avatarInitial(name)}</span>
      )}
    </span>
  );
}
