"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, Check, Loader2, RotateCw, Trash2, Upload, ZoomIn, ZoomOut } from "@/components/icons";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EntityAvatar } from "@/components/crm/entity-avatar";
import { uploadFile } from "@/components/crm/image-upload";
import { AVATAR_ACCEPT, AVATAR_FORMAT_HINT, AVATAR_PRESETS } from "@/lib/avatar";
import { cn } from "@/lib/utils";

const CROP_VIEW = 240;
const EXPORT_SIZE = 512;

function isImageCandidate(file: File) {
  if (file.type.startsWith("image/")) return true;
  return /\.(jpg|jpeg|png|webp|gif|avif|bmp|ico|svg|tif|tiff|heic|heif)$/i.test(file.name);
}

function loadImg(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("decode_failed"));
    img.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number) {
  return new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), mime, quality));
}

/**
 * 客户 & 用户头像上传器：
 * - 点击选择 / 拖入图片文件 / 粘贴图片
 * - 兼容 JPG/PNG/WebP/GIF/AVIF/BMP/SVG/ICO/TIFF/HEIC 等格式
 * - 支持在弹窗内拖动定位、缩放、旋转裁剪后转成高清 WebP/PNG 上传；浏览器无法解码的格式自动回退直传后端
 * - 支持一键选择预设主题头像或移除头像
 * - 支持表单隐藏字段模式（传 name）或即时保存模式（传 onSave）
 */
export function AvatarUpload({
  name,
  value: controlledValue,
  defaultValue,
  displayName,
  shape = "circle",
  compact = false,
  disabled = false,
  onSave,
  onChange,
  className,
}: {
  /** 表单模式：写入隐藏 input 的 name */
  name?: string;
  value?: string | null;
  defaultValue?: string | null;
  /** 无图片时显示首字的实体名（客户名 / 用户名） */
  displayName?: string | null;
  shape?: "circle" | "rounded";
  /** 紧凑模式：用于客户详情页大头像，支持直接拖入图片或点击打开设置弹窗 */
  compact?: boolean;
  disabled?: boolean;
  /** 即时保存回调（例如详情页直接改头像，返回 { ok, message }） */
  onSave?: (url: string | null) => Promise<{ ok?: boolean; message?: string } | void>;
  onChange?: (url: string) => void;
  className?: string;
}) {
  const [innerUrl, setInnerUrl] = useState(defaultValue ?? "");
  const url = controlledValue !== undefined ? (controlledValue ?? "") : innerUrl;
  const [busy, setBusy] = useState(false);
  const [draggingFile, setDraggingFile] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [cropFile, setCropFile] = useState<{ file: File; objectUrl: string; w: number; h: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function commit(nextUrl: string) {
    if (controlledValue === undefined) setInnerUrl(nextUrl);
    onChange?.(nextUrl);
    if (onSave) {
      setBusy(true);
      try {
        const res = await onSave(nextUrl || null);
        if (res && res.ok === false) {
          toast.error(res.message || "保存头像失败");
        } else {
          toast.success(nextUrl ? "头像已更新" : "已移除头像");
        }
      } catch {
        toast.error("保存头像失败，请重试");
      } finally {
        setBusy(false);
      }
    }
  }

  async function handleIncomingFile(file: File) {
    if (disabled || busy) return;
    if (!isImageCandidate(file)) {
      toast.error("请拖入或选择图片文件");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast.error("图片不能超过 10MB");
      return;
    }
    // 尝试浏览器加载用于可视化拖动裁剪；SVG/BMP/TIFF/AVIF/WebP/PNG/JPG 均可直接裁剪并转成全浏览器兼容的 WebP/PNG
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await loadImg(objectUrl);
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        setCropFile({ file, objectUrl, w: img.naturalWidth, h: img.naturalHeight });
        return;
      }
      URL.revokeObjectURL(objectUrl);
    } catch {
      URL.revokeObjectURL(objectUrl);
    }
    // 浏览器无法解码（例如非 Safari 下的 HEIC / TIFF）：直接走后端多格式上传
    await uploadRaw(file);
  }

  async function uploadRaw(file: File | Blob, fileName?: string) {
    setBusy(true);
    try {
      const uploaded = await uploadFile(file, undefined, fileName ?? (file instanceof File ? file.name : "avatar.webp"));
      await commit(uploaded);
      setPickerOpen(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "上传失败");
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  const dropHandlers = {
    onDragOver: (e: React.DragEvent) => {
      if (disabled) return;
      if (e.dataTransfer.types.includes("Files")) {
        e.preventDefault();
        setDraggingFile(true);
      }
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setDraggingFile(false);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDraggingFile(false);
      if (disabled) return;
      const f = Array.from(e.dataTransfer.files).find(isImageCandidate) ?? e.dataTransfer.files[0];
      if (f) void handleIncomingFile(f);
    },
  };

  const fileInput = (
    <input
      ref={inputRef}
      type="file"
      accept={AVATAR_ACCEPT}
      className="hidden"
      onChange={(e) => {
        const f = e.target.files?.[0];
        if (f) void handleIncomingFile(f);
        e.target.value = "";
      }}
    />
  );

  const cropModal = cropFile && (
    <AvatarCropDialog
      file={cropFile.file}
      objectUrl={cropFile.objectUrl}
      naturalW={cropFile.w}
      naturalH={cropFile.h}
      shape={shape}
      busy={busy}
      onClose={() => {
        URL.revokeObjectURL(cropFile.objectUrl);
        setCropFile(null);
      }}
      onUploadOriginal={
        cropFile.file.type === "image/gif"
          ? async () => {
              const f = cropFile.file;
              URL.revokeObjectURL(cropFile.objectUrl);
              setCropFile(null);
              await uploadRaw(f);
            }
          : undefined
      }
      onConfirm={async (blob, outName) => {
        URL.revokeObjectURL(cropFile.objectUrl);
        setCropFile(null);
        await uploadRaw(blob, outName);
      }}
    />
  );

  // 紧凑模式：直接覆盖在客户详情页头像上，支持点击打开弹窗或直接把图片拖进来
  if (compact) {
    return (
      <div className={cn("relative inline-flex", className)} {...dropHandlers}>
        {name && <input type="hidden" name={name} value={url} />}
        {fileInput}
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => !disabled && setPickerOpen(true)}
          title={disabled ? undefined : "点击设置或直接拖入图片更换头像"}
          className={cn(
            "group relative rounded-2xl outline-none transition-transform focus-visible:ring-3 focus-visible:ring-ring/50",
            !disabled && "cursor-pointer",
            draggingFile && "scale-105 ring-2 ring-brand ring-offset-2",
          )}
        >
          <EntityAvatar src={url} name={displayName} shape={shape} size="lg" />
          {!disabled && (
            <span
              className={cn(
                "absolute inset-0 flex flex-col items-center justify-center gap-0.5 bg-black/50 text-white transition-opacity",
                shape === "circle" ? "rounded-full" : "rounded-2xl",
                busy || draggingFile ? "opacity-100" : "opacity-0 group-hover:opacity-100",
              )}
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Camera className="size-4" />}
              <span className="text-[10px] font-medium">{draggingFile ? "松手上传" : "换头像"}</span>
            </span>
          )}
        </button>

        <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>设置头像</DialogTitle>
              <DialogDescription>点击选择、拖入图片，或选用下方预设风格</DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-2">
              <div
                {...dropHandlers}
                onPaste={(e) => {
                  const f = Array.from(e.clipboardData.files)[0];
                  if (f) {
                    e.preventDefault();
                    void handleIncomingFile(f);
                  }
                }}
                onClick={() => inputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => e.key === "Enter" && inputRef.current?.click()}
                className={cn(
                  "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors",
                  draggingFile ? "border-brand bg-brand-soft/40" : "border-border hover:border-brand/60 hover:bg-muted/40",
                )}
              >
                <EntityAvatar src={url} name={displayName} shape={shape} size="xl" />
                <div className="mt-1 flex items-center gap-1.5 text-sm font-medium text-foreground">
                  <Upload className="size-4 text-brand" />
                  <span>点击选择图片，或直接拖到这里</span>
                </div>
                <p className="text-xs text-muted-foreground">{AVATAR_FORMAT_HINT}</p>
              </div>

              <div>
                <p className="mb-2 text-xs font-medium text-muted-foreground">或快速选用预设头像</p>
                <div className="grid grid-cols-5 gap-2">
                  {AVATAR_PRESETS.map((p) => {
                    const presetVal = `preset:${p.key}`;
                    const active = url === presetVal;
                    return (
                      <button
                        key={p.key}
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          await commit(presetVal);
                          setPickerOpen(false);
                        }}
                        title={p.label}
                        className={cn(
                          "relative flex flex-col items-center gap-1 rounded-lg border p-1.5 transition-colors hover:bg-muted/60",
                          active ? "border-brand bg-brand-soft/30" : "border-transparent",
                        )}
                      >
                        <EntityAvatar src={presetVal} name={displayName} shape={shape} size="md" />
                        <span className="text-[11px] text-muted-foreground">{p.label}</span>
                        {active && (
                          <span className="absolute top-1 right-1 grid size-4 place-items-center rounded-full bg-brand text-white">
                            <Check className="size-2.5" />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
            <DialogFooter className="flex-row justify-between sm:justify-between">
              {url ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:text-destructive"
                  disabled={busy}
                  onClick={async () => {
                    await commit("");
                    setPickerOpen(false);
                  }}
                >
                  <Trash2 className="size-3.5" /> 恢复默认
                </Button>
              ) : (
                <span />
              )}
              <Button type="button" variant="outline" onClick={() => setPickerOpen(false)}>
                关闭
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        {cropModal}
      </div>
    );
  }

  // 表单 / 面板完整模式：带拖动上传区 + 预设快选
  return (
    <div className={cn("space-y-2.5", className)}>
      {name && <input type="hidden" name={name} value={url} />}
      {fileInput}
      <div
        {...dropHandlers}
        onPaste={(e) => {
          const f = Array.from(e.clipboardData.files)[0];
          if (f) {
            e.preventDefault();
            void handleIncomingFile(f);
          }
        }}
        className={cn(
          "flex flex-wrap items-center gap-3.5 rounded-xl border border-dashed p-3 transition-colors",
          draggingFile ? "border-brand bg-brand-soft/35" : "border-border/80 bg-muted/20 hover:border-border",
        )}
      >
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => inputRef.current?.click()}
          className="group relative shrink-0 cursor-pointer rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          aria-label="选择或拖入头像图片"
        >
          <EntityAvatar src={url} name={displayName} shape={shape} size="lg" />
          <span
            className={cn(
              "absolute inset-0 flex items-center justify-center bg-black/45 text-white transition-opacity",
              shape === "circle" ? "rounded-full" : "rounded-2xl",
              busy || draggingFile ? "opacity-100" : "opacity-0 group-hover:opacity-100",
            )}
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Camera className="size-4" />}
          </span>
        </button>

        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="xs" variant="outline" disabled={disabled || busy} onClick={() => inputRef.current?.click()}>
              <Upload className="size-3.5" />
              {url ? "更换图片" : "选择图片"}
            </Button>
            {url && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="text-muted-foreground hover:text-destructive"
                disabled={disabled || busy}
                onClick={() => void commit("")}
              >
                <Trash2 className="size-3.5" /> 移除
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {draggingFile ? "松开鼠标即可上传并裁剪…" : `可点击选择或直接把图片拖到这里 · ${AVATAR_FORMAT_HINT}`}
          </p>
        </div>
      </div>

      {/* 预设色块快选 */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs text-muted-foreground">预设：</span>
        {AVATAR_PRESETS.map((p) => {
          const presetVal = `preset:${p.key}`;
          const active = url === presetVal;
          return (
            <button
              key={p.key}
              type="button"
              disabled={disabled || busy}
              title={p.label}
              onClick={() => void commit(presetVal)}
              className={cn(
                "relative size-6 rounded-full transition-transform hover:scale-110",
                active && "ring-2 ring-brand ring-offset-2",
              )}
              style={{ background: p.bg }}
            >
              {active && <Check className="mx-auto size-3 text-white" />}
            </button>
          );
        })}
      </div>
      {cropModal}
    </div>
  );
}

/** 拖动定位 + 缩放 + 旋转的头像裁剪弹窗 */
function AvatarCropDialog({
  file,
  objectUrl,
  naturalW,
  naturalH,
  shape,
  busy,
  onClose,
  onUploadOriginal,
  onConfirm,
}: {
  file: File;
  objectUrl: string;
  naturalW: number;
  naturalH: number;
  shape: "circle" | "rounded";
  busy: boolean;
  onClose: () => void;
  onUploadOriginal?: () => void;
  onConfirm: (blob: Blob, fileName: string) => void;
}) {
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ x0: number; y0: number; ox: number; oy: number } | null>(null);
  const [exporting, setExporting] = useState(false);

  // 基础铺满裁剪框的比例
  const baseScale = Math.max(CROP_VIEW / naturalW, CROP_VIEW / naturalH);
  const scale = baseScale * zoom;

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!dragRef.current) return;
      setOffset({
        x: dragRef.current.ox + (e.clientX - dragRef.current.x0),
        y: dragRef.current.oy + (e.clientY - dragRef.current.y0),
      });
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, []);

  async function handleExport() {
    setExporting(true);
    try {
      const img = await loadImg(objectUrl);
      const canvas = document.createElement("canvas");
      canvas.width = EXPORT_SIZE;
      canvas.height = EXPORT_SIZE;
      const ctx = canvas.getContext("2d")!;
      const ratio = EXPORT_SIZE / CROP_VIEW;

      ctx.save();
      ctx.translate(EXPORT_SIZE / 2 + offset.x * ratio, EXPORT_SIZE / 2 + offset.y * ratio);
      ctx.rotate((rotation * Math.PI) / 180);
      const drawW = naturalW * scale * ratio;
      const drawH = naturalH * scale * ratio;
      ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
      ctx.restore();

      // 优先导出 WebP（支持透明、体积小、全现代浏览器兼容），不支持则退回 PNG
      let blob = await canvasToBlob(canvas, "image/webp", 0.9);
      let outName = "avatar.webp";
      if (!blob || blob.type !== "image/webp") {
        blob = await canvasToBlob(canvas, "image/png", 0.92);
        outName = "avatar.png";
      }
      if (!blob) throw new Error("裁剪导出失败");
      onConfirm(blob, outName);
    } catch {
      toast.error("图片裁剪失败，已尝试直接上传原图");
      onConfirm(file, file.name);
    } finally {
      setExporting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>调整头像位置与大小</DialogTitle>
          <DialogDescription>在框内拖动图片调整构图，滚动滑块缩放</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col items-center gap-4 py-2">
          <div
            onPointerDown={(e) => {
              e.preventDefault();
              dragRef.current = { x0: e.clientX, y0: e.clientY, ox: offset.x, oy: offset.y };
            }}
            onWheel={(e) => {
              e.preventDefault();
              setZoom((z) => Math.min(3, Math.max(0.8, Number((z - e.deltaY * 0.0015).toFixed(2)))));
            }}
            style={{ width: CROP_VIEW, height: CROP_VIEW }}
            className="relative cursor-grab overflow-hidden rounded-2xl border bg-muted/60 select-none active:cursor-grabbing"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={objectUrl}
              alt="裁剪预览"
              draggable={false}
              className="pointer-events-none absolute top-1/2 left-1/2 max-w-none origin-center"
              style={{
                width: naturalW * scale,
                height: naturalH * scale,
                transform: `translate(-50%, -50%) translate(${offset.x}px, ${offset.y}px) rotate(${rotation}deg)`,
              }}
            />
            {/* 遮罩参考框 */}
            <div
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-0 ring-2 ring-white/90 ring-inset",
                shape === "circle" ? "rounded-full shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" : "rounded-2xl",
              )}
            />
          </div>

          <div className="flex w-full max-w-xs items-center gap-2.5">
            <ZoomOut className="size-4 shrink-0 text-muted-foreground" />
            <input
              type="range"
              min={0.8}
              max={3}
              step={0.05}
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
              aria-label="缩放比例"
              className="h-1.5 flex-1 cursor-pointer accent-brand"
            />
            <ZoomIn className="size-4 shrink-0 text-muted-foreground" />
            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              onClick={() => setRotation((r) => (r + 90) % 360)}
              title="旋转 90°"
              aria-label="旋转 90°"
            >
              <RotateCw className="size-3.5" />
            </Button>
          </div>
        </div>

        <DialogFooter className="flex-wrap gap-2">
          {onUploadOriginal && (
            <Button type="button" variant="outline" size="sm" disabled={busy || exporting} onClick={onUploadOriginal} className="mr-auto">
              保留 GIF 动图直传
            </Button>
          )}
          <Button type="button" variant="ghost" disabled={busy || exporting} onClick={onClose}>
            取消
          </Button>
          <Button type="button" disabled={busy || exporting} onClick={() => void handleExport()}>
            {exporting || busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
            确认上传
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
