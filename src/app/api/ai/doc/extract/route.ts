import { randomBytes } from "node:crypto";
import { can, getCurrentUser } from "@/server/auth";
import { canUseTradeDocs } from "@/server/trade-docs";
import { cleanName, extractText, mimeOf, pdfPageImages } from "@/server/files";
import { convertLegacyOffice } from "@/server/doc-templates";
import { guessTemplateRole } from "@/server/doc-fill";
import { putObject } from "@/server/storage";

const MAX_BYTES = 15 * 1024 * 1024;
const IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/**
 * 单据工作台上传参考资料（L/C PDF、Excel 装箱单、Word、图片）：
 * - 电子版 PDF / Excel / Word 抽纯文本；
 * - 扫描件 PDF 自动调用 pdfPageImages 渲染裁剪为最多 6 页清晰 JPEG，交由多模态 AI 直接识图！
 * - Excel / Word 额外把原文件存一份（.xls/.doc 先转成 xlsx/docx），并判断它更像「要填的模板」还是「数据」，
 *   这样用户发「模板 A + 数据 B」就能直接生成填好的 A。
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

  // Excel / Word：存原文件 + 判断模板还是数据
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  let office: { fileKey: string; fileFormat: "xlsx" | "docx"; role: "template" | "data" } | null = null;
  if (["xlsx", "xls", "xlsm", "docx", "doc"].includes(ext)) {
    const format: "xlsx" | "docx" = ext.startsWith("xls") ? "xlsx" : "docx";
    let source: Buffer | null = buf;
    if (ext === "xls" || ext === "doc") source = await convertLegacyOffice(buf, ext);
    if (source) {
      const role = await guessTemplateRole(source, format, name);
      const fileKey = `${user.tenantId}/doc-fill/tpl-${Date.now().toString(36)}${randomBytes(6).toString("hex")}.${format}`;
      await putObject(fileKey, source, {
        contentType:
          format === "xlsx"
            ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      });
      office = { fileKey, fileFormat: format, role };
    }
  }

  const res = await extractText(buf, name, mime);
  if (res.text) {
    return Response.json({
      name,
      mime,
      kind: "text",
      text: res.text.slice(0, 30_000),
      chars: res.text.length,
      ...(office ?? {}),
    });
  }
  if (office) return Response.json({ name, mime, kind: "office", ...office });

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
