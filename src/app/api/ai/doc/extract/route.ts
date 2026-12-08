import { can, getCurrentUser } from "@/server/auth";
import { canUseTradeDocs } from "@/server/trade-docs";
import { cleanName, extractText, mimeOf, pdfPageImages } from "@/server/files";

const MAX_BYTES = 15 * 1024 * 1024;
const IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/**
 * 单据工作台上传参考资料（L/C PDF、Excel 装箱单、Word、图片）：
 * - 电子版 PDF / Excel / Word 抽纯文本；
 * - 扫描件 PDF 自动调用 pdfPageImages 渲染裁剪为最多 6 页清晰 JPEG，交由多模态 AI 直接识图！
 */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "请先登录" }, { status: 401 });
  if (!canUseTradeDocs(user) || !can(user, "ai.use")) return Response.json({ error: "没有权限" }, { status: 403 });

  const fd = await request.formData().catch(() => null);
  const file = fd?.get("file");
  if (!(file instanceof File)) return Response.json({ error: "请选择文件" }, { status: 400 });
  if (file.size <= 0 || file.size > MAX_BYTES) return Response.json({ error: "文件需在 15MB 以内" }, { status: 400 });

  const name = cleanName(file.name);
  const mime = mimeOf(name, file.type);
  const buf = Buffer.from(await file.arrayBuffer());

  if (IMAGE_MIME.has(mime)) {
    if (buf.length > 5 * 1024 * 1024) return Response.json({ error: "图片不能超过 5MB" }, { status: 400 });
    return Response.json({
      name,
      mime,
      kind: "image",
      imageDataUrl: `data:${mime};base64,${buf.toString("base64")}`,
    });
  }

  const res = await extractText(buf, name, mime);
  if (res.text) {
    return Response.json({
      name,
      mime,
      kind: "text",
      text: res.text.slice(0, 30_000),
      chars: res.text.length,
    });
  }

  // 扫描件 PDF：自动把每一页转成裁剪后的清晰 JPEG 给多模态 AI 识别（最多 6 页）
  if (mime === "application/pdf" || /\.pdf$/i.test(name)) {
    try {
      const rendered = await pdfPageImages(buf, { from: 1, max: 6 });
      if (rendered.pages.length) {
        return Response.json({
          name,
          mime,
          kind: "pdf-images",
          imageDataUrls: rendered.pages.map((p) => p.url),
          totalPages: rendered.total,
        });
      }
    } catch (e) {
      console.error("[doc-extract] pdfPageImages failed:", e);
    }
  }

  return Response.json(
    { error: "未能从文件里识别出文字或页面图像，请检查文件是否损坏" },
    { status: 422 },
  );
}
