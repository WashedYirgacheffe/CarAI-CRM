import { getCurrentUser } from "@/server/auth";
import { deleteDocTemplate, listDocTemplates, reanalyzeDocTemplate, updateDocTemplateMapping } from "@/server/doc-templates";
import { canUseTradeDocs } from "@/server/trade-docs";
import { isDocType } from "@/lib/trade-docs/schema";
import type { TemplateMapping } from "@/lib/trade-docs/template-types";

export const maxDuration = 120;

/** 更新自定义模板名称 / 映射，或重新触发 AI 识别 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "请先登录" }, { status: 401 });
  if (!canUseTradeDocs(user)) return Response.json({ error: "没有权限" }, { status: 403 });
  const { id } = await params;
  const body = (await request.json().catch(() => null)) as {
    name?: string;
    docType?: string;
    sheetName?: string | null;
    mapping?: Partial<TemplateMapping>;
    reanalyze?: boolean;
  } | null;
  if (!body) return Response.json({ error: "请求体无效" }, { status: 400 });

  try {
    const updated = body.reanalyze
      ? await reanalyzeDocTemplate(user.tenantId, id, body.sheetName)
      : await updateDocTemplateMapping(user.tenantId, id, {
          name: body.name,
          docType: body.docType === "multi" || isDocType(body.docType) ? body.docType : undefined,
          sheetName: body.sheetName,
          mapping: body.mapping,
        });
    if (!updated) return Response.json({ error: "模板不存在" }, { status: 404 });
    return Response.json({ ok: true, template: updated, templates: await listDocTemplates(user.tenantId) });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "更新失败" }, { status: 400 });
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "请先登录" }, { status: 401 });
  if (!canUseTradeDocs(user)) return Response.json({ error: "没有权限" }, { status: 403 });
  const { id } = await params;
  await deleteDocTemplate(user.tenantId, id);
  return Response.json({ ok: true, templates: await listDocTemplates(user.tenantId) });
}
