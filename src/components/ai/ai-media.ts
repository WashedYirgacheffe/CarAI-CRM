"use client";

/**
 * 给 AI 看的多图和多视频：都在浏览器里先处理好再发——
 * 支持一次最多 20 个附件（多张名片 / 产品图 + 多个视频 + 文档）；
 * 图片自动缩放转 JPEG 并可选同步存到站内存储拿到 uploadedUrl（方便直接设为客户/用户头像或产品图）；
 * 视频按数量和时长自适应抽帧，保证多视频也不会爆掉上下文或请求体。
 */

import { uploadCrmFile } from "@/lib/upload-file";
import { uploadFile } from "@/components/crm/image-upload";

export type AiAttachment = {
  id: string;
  /** file = PDF、Excel、Word 等文档：先传到服务器抽出文字，发给 AI 的是 fileId */
  kind: "image" | "video" | "file";
  fileId?: string;
  /** 图片上传到站内存储后的可访问 URL（用于直接设为客户/用户头像等） */
  uploadedUrl?: string;
  name: string;
  /** 发给模型的画面（data URL） */
  frames: string[];
  /** 视频每一帧的秒数 */
  times?: number[];
  duration?: number;
  /** 对话里显示的小图（存进历史，体积小） */
  thumb: string;
};

export const MAX_ATTACHMENTS = 20;
const THUMB_SIDE = 160;
const IMAGE_EXT_RE = /\.(jpg|jpeg|png|webp|gif|avif|bmp|ico|svg|tif|tiff|heic|heif)$/i;
const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|ogv|mkv)$/i;

const uid = () => Math.random().toString(36).slice(2, 10);

function draw(src: CanvasImageSource, w: number, h: number, max: number, quality: number) {
  const k = Math.min(1, max / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * k));
  canvas.height = Math.max(1, Math.round(h * k));
  const ctx = canvas.getContext("2d")!;
  // 透明的 PNG / SVG 垫白底，转 JPEG 不变黑
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", quality);
}

function loadImage(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片读不出来"));
    img.src = url;
  });
}

export async function imageAttachment(
  blob: Blob,
  name = "图片",
  opts?: { maxSide?: number; quality?: number; upload?: boolean },
): Promise<AiAttachment> {
  const maxSide = opts?.maxSide ?? 1280;
  const quality = opts?.quality ?? 0.84;
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    let uploadedUrl: string | undefined;
    if (opts?.upload !== false && blob.size <= 10 * 1024 * 1024) {
      // 静默存一份到站内存储，方便 AI 直接拿去做客户/用户头像或产品主图（失败不影响识图）
      uploadedUrl = await uploadFile(blob, undefined, name).catch(() => undefined);
    }
    return {
      id: uid(),
      kind: "image",
      name,
      uploadedUrl,
      frames: [draw(img, w, h, maxSide, quality)],
      thumb: draw(img, w, h, THUMB_SIDE, 0.7),
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 页面上的一张图片（产品图、头像、WhatsApp 里的图）：同源的直接画，跨域的先下载 */
export async function imageFromElement(el: HTMLImageElement): Promise<AiAttachment> {
  const name = el.alt?.trim() || decodeURIComponent(el.currentSrc.split("/").pop()?.split("?")[0] ?? "") || "页面图片";
  const res = await fetch(el.currentSrc || el.src, { credentials: "include" });
  if (!res.ok) throw new Error("图片下载失败");
  return imageAttachment(await res.blob(), name.slice(0, 60));
}

const seek = (v: HTMLVideoElement, t: number) =>
  new Promise<void>((resolve, reject) => {
    const done = () => {
      v.removeEventListener("seeked", done);
      resolve();
    };
    v.addEventListener("seeked", done);
    v.addEventListener("error", () => reject(new Error("视频读不出来")), { once: true });
    v.currentTime = t;
  });

export async function videoAttachment(
  src: Blob | string,
  name = "视频",
  opts?: { maxFrames?: number },
): Promise<AiAttachment> {
  const url = typeof src === "string" ? src : URL.createObjectURL(src);
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  v.crossOrigin = "anonymous";
  v.src = url;
  try {
    await new Promise<void>((resolve, reject) => {
      v.onloadeddata = () => resolve();
      v.onerror = () => reject(new Error("这个视频格式浏览器读不了"));
      setTimeout(() => reject(new Error("视频加载超时")), 25_000);
    });
    const duration = Number.isFinite(v.duration) ? v.duration : 0;
    const cap = opts?.maxFrames ?? 6;
    // 短视频少抽几帧，多视频时自适应减少每段抽帧数，避开第 0 秒黑屏
    const ideal = duration < 4 ? 3 : duration < 20 ? 5 : 6;
    const n = Math.max(2, Math.min(cap, ideal));
    const times = Array.from({ length: n }, (_, i) => Math.min(Math.max(0, duration - 0.05), ((i + 0.5) / n) * Math.max(0.5, duration)));
    const frames: string[] = [];
    let thumb = "";
    for (const t of times) {
      await seek(v, Math.max(0, t));
      frames.push(draw(v, v.videoWidth || 640, v.videoHeight || 360, 720, 0.72));
      if (!thumb) thumb = draw(v, v.videoWidth || 640, v.videoHeight || 360, THUMB_SIDE, 0.7);
    }
    return { id: uid(), kind: "video", name, frames, times, duration, thumb };
  } finally {
    if (typeof src !== "string") URL.revokeObjectURL(url);
  }
}

/** 选的、粘贴的、拖进来的多图 / 多视频 / 文档：自动分批适配清晰度与抽帧数 */
export async function filesToAttachments(files: Iterable<File>): Promise<{ items: AiAttachment[]; skipped: number }> {
  const list = Array.from(files);
  const imageCount = list.filter((f) => f.type.startsWith("image/") || IMAGE_EXT_RE.test(f.name)).length;
  const videoCount = list.filter((f) => f.type.startsWith("video/") || VIDEO_EXT_RE.test(f.name)).length;
  // 多图（如一次传 8～20 张名片）适当压缩分辨率，既清晰识别文字又不超时
  const imgMaxSide = imageCount > 10 ? 896 : imageCount > 5 ? 1024 : 1280;
  const imgQuality = imageCount > 10 ? 0.76 : 0.82;
  const videoMaxFrames = videoCount >= 4 ? 3 : videoCount >= 2 ? 4 : 6;

  const items: AiAttachment[] = [];
  let skipped = 0;
  for (const f of list) {
    try {
      const isImg = f.type.startsWith("image/") || IMAGE_EXT_RE.test(f.name);
      const isVid = f.type.startsWith("video/") || VIDEO_EXT_RE.test(f.name);
      if (isImg) {
        items.push(await imageAttachment(f, f.name || "图片", { maxSide: imgMaxSide, quality: imgQuality }));
      } else if (isVid) {
        items.push(await videoAttachment(f, f.name || "视频", { maxFrames: videoMaxFrames }));
      } else {
        const r = await uploadCrmFile(f);
        items.push({ id: uid(), kind: "file", name: r.name, fileId: r.id, frames: [], thumb: "" });
      }
    } catch {
      skipped++;
    }
  }
  return { items, skipped };
}
