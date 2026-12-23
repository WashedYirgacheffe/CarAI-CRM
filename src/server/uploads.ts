import "server-only";

export { UPLOAD_DIR } from "@/server/storage";

export const IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/pjpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/bmp": "bmp",
  "image/x-ms-bmp": "bmp",
  "image/tiff": "tiff",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
};

export const VIDEO_TYPES: Record<string, string> = {
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "video/x-m4v": "m4v",
  "video/ogg": "ogv",
  "video/x-matroska": "mkv",
};

/** 扩展名 → 规范 MIME（部分浏览器对 heic / avif / bmp / ico 不填 Content-Type，用文件名补判） */
export const EXT_TO_MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  bmp: "image/bmp",
  tif: "image/tiff",
  tiff: "image/tiff",
  heic: "image/heic",
  heif: "image/heif",
  ico: "image/x-icon",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  m4v: "video/x-m4v",
  ogv: "video/ogg",
  mkv: "video/x-matroska",
};

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

/** 扩展名 → MIME */
export const MIME_OF: Record<string, string> = {
  ...Object.fromEntries(Object.entries({ ...IMAGE_TYPES, ...VIDEO_TYPES }).map(([mime, ext]) => [ext, mime])),
  jpg: "image/jpeg",
  bmp: "image/bmp",
  ico: "image/x-icon",
};

/** 从 Content-Type 或文件名推断受支持的媒体类型 */
export function detectMediaUpload(contentType: string | null, fileName?: string | null): { mime: string; ext: string; isVideo: boolean } | null {
  const rawType = (contentType ?? "").split(";")[0].trim().toLowerCase();
  if (rawType in IMAGE_TYPES) return { mime: rawType, ext: IMAGE_TYPES[rawType], isVideo: false };
  if (rawType in VIDEO_TYPES) return { mime: rawType, ext: VIDEO_TYPES[rawType], isVideo: true };
  if (fileName) {
    const ext = fileName.trim().toLowerCase().split(".").pop() ?? "";
    const inferred = EXT_TO_MIME[ext];
    if (inferred) {
      if (inferred in IMAGE_TYPES) return { mime: inferred, ext: IMAGE_TYPES[inferred], isVideo: false };
      if (inferred in VIDEO_TYPES) return { mime: inferred, ext: VIDEO_TYPES[inferred], isVideo: true };
    }
  }
  return null;
}

/** 文件 URL（/api/files/<tenantId>/<name>）→ 存储 key；不合法（越界、格式不对）返回 null */
export function resolveUpload(tenantId: string, segments: string[]) {
  if (segments.length !== 2 || segments[0] !== tenantId) return null;
  if (!/^[a-z0-9]+\.(jpg|png|webp|gif|avif|bmp|tiff|heic|heif|ico|mp4|webm|mov|m4v|ogv|mkv)$/.test(segments[1])) return null;
  return `${segments[0]}/${segments[1]}`;
}
