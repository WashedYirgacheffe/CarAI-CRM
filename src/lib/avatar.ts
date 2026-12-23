/** 客户 & 用户头像共用常量、预设风格和校验 */

export const AVATAR_ACCEPT =
  "image/*,.jpg,.jpeg,.png,.webp,.gif,.avif,.bmp,.ico,.svg,.tif,.tiff,.heic,.heif";

export const AVATAR_FORMAT_HINT = "支持 JPG、PNG、WebP、GIF、AVIF、BMP、SVG、ICO、HEIC 等常见图片，最大 10MB";

export type AvatarPreset = {
  key: string;
  label: string;
  bg: string;
  fg: string;
};

export const AVATAR_PRESETS: readonly AvatarPreset[] = [
  { key: "sky", label: "晴空蓝", bg: "linear-gradient(135deg, #38bdf8 0%, #2563eb 100%)", fg: "#ffffff" },
  { key: "indigo", label: "深海靛", bg: "linear-gradient(135deg, #818cf8 0%, #4f46e5 100%)", fg: "#ffffff" },
  { key: "violet", label: "紫罗兰", bg: "linear-gradient(135deg, #c084fc 0%, #7c3aed 100%)", fg: "#ffffff" },
  { key: "emerald", label: "翡翠绿", bg: "linear-gradient(135deg, #34d399 0%, #059669 100%)", fg: "#ffffff" },
  { key: "teal", label: "松石青", bg: "linear-gradient(135deg, #2dd4bf 0%, #0d9488 100%)", fg: "#ffffff" },
  { key: "amber", label: "琥珀金", bg: "linear-gradient(135deg, #fbbf24 0%, #d97706 100%)", fg: "#ffffff" },
  { key: "orange", label: "暖阳橙", bg: "linear-gradient(135deg, #fb923c 0%, #ea580c 100%)", fg: "#ffffff" },
  { key: "rose", label: "珊瑚红", bg: "linear-gradient(135deg, #fb7185 0%, #e11d48 100%)", fg: "#ffffff" },
  { key: "pink", label: "樱花粉", bg: "linear-gradient(135deg, #f472b6 0%, #db2777 100%)", fg: "#ffffff" },
  { key: "slate", label: "石墨灰", bg: "linear-gradient(135deg, #64748b 0%, #334155 100%)", fg: "#ffffff" },
];

export function findAvatarPreset(value: string | null | undefined): AvatarPreset | null {
  if (!value || !value.startsWith("preset:")) return null;
  const key = value.slice("preset:".length);
  return AVATAR_PRESETS.find((p) => p.key === key) ?? null;
}

/** 校验头像值：允许站内上传路径 /api/files/...、预设 preset:<key>、或 http(s) 图片地址 */
export function normalizeAvatarUrl(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  if (v.startsWith("preset:")) {
    return findAvatarPreset(v) ? v : null;
  }
  if (/^\/api\/files\/[a-z0-9_-]+\/[a-z0-9]+\.[a-z0-9]{2,5}$/i.test(v)) {
    return v;
  }
  if (/^https?:\/\/[^\s<>"]+$/i.test(v) && v.length <= 500) {
    return v;
  }
  return null;
}

/** 提取头像首字母/首字 */
export function avatarInitial(name: string | null | undefined): string {
  const s = (name ?? "").trim();
  if (!s) return "?";
  const c = Array.from(s)[0] ?? "?";
  return /[a-z]/i.test(c) ? c.toUpperCase() : c;
}
