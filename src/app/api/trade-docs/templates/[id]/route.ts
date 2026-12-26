import { can, getCurrentUser } from "@/server/auth";
import { tenantDb } from "@/server/db";
import { deleteDocTemplate, listDocTemplates, reanalyzeDocTemplate, updateDocTemplateMapping } from "@/server/doc-templates";
import { canUseTradeDocs } from "@/server/trade-docs";
import { isDocType } from "@/lib/trade-docs/schema";
import type { TemplateMapping } from "@/lib/trade-docs/template-types";

export const maxDuration = 120;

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

/** 更新自定义模板名称 / 映射，或重新触发 AI 识别 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "请先登录" }, { status: 401 });
  if (user.apiToken?.readonly) return Response.json({ error: "只读 API Key 不能修改模板" }, { status: 403 });
  if (!canUseTradeDocs(user) || !canManageDocTemplates(user)) return Response.json({ error: "没有权限修改企业单据模板" }, { status: 403 });
  const { id } = await params;
  const body = (await request.json().catch(() => null)) as {
    name?: string;
    docType?: string;
    sheetName?: string | null;
    mapping?: Partial<TemplateMapping>;
    reanalyze?: boolean;
  } | null;
  if (!body) return Response.json({ error: "请求体无效" }, { status: 400 });
  if (body.reanalyze && !can(user, "ai.use")) {
    return Response.json({ error: "重新识别模板需要 AI 使用权限" }, { status: 403 });
  }

  const nextDocType = body.docType === "multi" || isDocType(body.docType) ? body.docType : undefined;
  try {
    const updated = body.reanalyze
      ? await reanalyzeDocTemplate(user.tenantId, id, body.sheetName, nextDocType)
      : await updateDocTemplateMapping(user.tenantId, id, {
          name: body.name,
          docType: nextDocType,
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
  if (user.apiToken?.readonly) return Response.json({ error: "只读 API Key 不能删除模板" }, { status: 403 });
  if (!canUseTradeDocs(user)) return Response.json({ error: "没有权限" }, { status: 403 });
  const { id } = await params;
  const existing = await tenantDb(user.tenantId).tradeDocTemplate.findFirst({
    where: { id },
    select: { id: true, createdById: true },
  });
  if (!existing) return Response.json({ error: "模板不存在" }, { status: 404 });
  if (existing.createdById !== user.id && !user.isOwner && !can(user, "settings.business")) {
    return Response.json({ error: "仅模板创建人或企业管理员可以删除该模板" }, { status: 403 });
  }
  await deleteDocTemplate(user.tenantId, id);
  return Response.json({ ok: true, templates: await listDocTemplates(user.tenantId) });
}
