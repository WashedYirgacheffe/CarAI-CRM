import { can, getCurrentUser } from "@/server/auth";
import { createDocTemplate, listDocTemplates } from "@/server/doc-templates";
import { canUseTradeDocs } from "@/server/trade-docs";
import { isDocType } from "@/lib/trade-docs/schema";

export const maxDuration = 120;

const MAX_BYTES = 15 * 1024 * 1024;

function canManageDocTemplates(user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>) {
  return (
    user.isOwner ||
    can(user, "settings.business") ||
    can(user, "order.create") ||
    can(user, "order.edit") ||
    can(user, "quotation.create") ||
    can(user, "quotation.edit")
  );
}

/** 列出本企业已上传的自定义单据模板 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "请先登录" }, { status: 401 });
  if (!canUseTradeDocs(user)) return Response.json({ error: "没有权限" }, { status: 403 });
  return Response.json({ templates: await listDocTemplates(user.tenantId) });
}

/** 上传公司原版 Excel / Word 模板，由 AI 自动识别字段与明细行映射（零占位符语法） */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "请先登录" }, { status: 401 });
  if (user.apiToken?.readonly) return Response.json({ error: "只读 API Key 不能上传模板" }, { status: 403 });
  if (!canUseTradeDocs(user) || !canManageDocTemplates(user)) return Response.json({ error: "没有权限管理企业单据模板" }, { status: 403 });
  if (!can(user, "ai.use")) return Response.json({ error: "上传模板需要 AI 使用权限" }, { status: 403 });

  const fd = await request.formData().catch(() => null);
  const file = fd?.get("file");
  if (!(file instanceof File)) return Response.json({ error: "请选择 Excel 或 Word 模板文件" }, { status: 400 });
  if (file.size <= 0 || file.size > MAX_BYTES) return Response.json({ error: "模板文件需在 15MB 以内" }, { status: 400 });

  const rawType = String(fd?.get("docType") ?? "pi");
  const docType = rawType === "multi" || isDocType(rawType) ? rawType : "pi";
  const name = String(fd?.get("name") ?? "").trim() || file.name.replace(/\.(xlsx|xls|docx|doc)$/i, "");
  const sheetName = String(fd?.get("sheetName") ?? "").trim() || null;

  try {
    const buf = Buffer.from(await file.arrayBuffer());
    const template = await createDocTemplate(user, { name, docType, fileName: file.name, buf, sheetName });
    return Response.json({ ok: true, template, templates: await listDocTemplates(user.tenantId) });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "模板上传解析失败" }, { status: 400 });
  }
}
