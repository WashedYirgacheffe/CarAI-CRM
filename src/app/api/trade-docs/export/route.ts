import { getCurrentUser } from "@/server/auth";
import { getCustomerForUser } from "@/server/customers";
import { exportByCustomTemplate } from "@/server/doc-templates";
import { saveFile } from "@/server/files";
import { canUseTradeDocs } from "@/server/trade-docs";
import { docTitle, isDocType, normalizeDoc } from "@/lib/trade-docs/schema";

export const maxDuration = 120;

/** 按企业上传的原版 .xlsx / .docx 模板填充并导出（100% 保留原文件样式、公式与红章签名）；可选直接归档到客户文件 */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "请先登录" }, { status: 401 });
  if (user.apiToken?.readonly) return Response.json({ error: "只读令牌无权执行此操作" }, { status: 403 });
  if (!canUseTradeDocs(user)) return Response.json({ error: "没有权限" }, { status: 403 });

  const body = (await request.json().catch(() => null)) as {
    templateId?: string;
    type?: string;
    data?: unknown;
    format?: "native" | "pdf";
    archiveCustomerId?: string | null;
    archiveOnly?: boolean;
  } | null;

  const templateId = typeof body?.templateId === "string" ? body.templateId : "";
  if (!templateId) return Response.json({ error: "请先选择一个自定义模板" }, { status: 400 });

  const data = normalizeDoc(body?.data);
  const type = isDocType(body?.type) ? body.type : "pi";
  const format = body?.format === "pdf" ? "pdf" : "native";

  try {
    const res = await exportByCustomTemplate(user.tenantId, templateId, data, format);
    const baseName = (docTitle(type, data) || res.templateName).replace(/[\\/:*?"<>|]/g, "_");
    const fileName = `${baseName}.${res.ext}`;

    if (body?.archiveOnly) {
      let targetCustomerId: string | null = null;
      if (typeof body.archiveCustomerId === "string" && body.archiveCustomerId.trim()) {
        const found = await getCustomerForUser(user, body.archiveCustomerId.trim());
        if (!found) return Response.json({ error: "目标客户不存在或无权访问" }, { status: 404 });
        if (!found.access.edit) return Response.json({ error: "没有编辑该客户的权限，无法归档到其客户文件" }, { status: 403 });
        targetCustomerId = found.customer.id;
      } else {
        return Response.json({ error: "请先选择要归档的目标客户" }, { status: 400 });
      }
      const saved = await saveFile(user, {
        customerId: targetCustomerId,
        name: fileName,
        mime: res.mime,
        buffer: res.buf,
        source: "trade_doc",
        note: `由自定义模板「${res.templateName}」生成`,
      });
      return Response.json({ ok: true, fileId: saved.id, fileName });
    }

    const encoded = encodeURIComponent(fileName);
    return new Response(new Uint8Array(res.buf), {
      headers: {
        "content-type": res.mime,
        "content-disposition": `attachment; filename="document.${res.ext}"; filename*=UTF-8''${encoded}`,
        "cache-control": "no-store",
      },
    });
  } catch (e) {
    console.error("[trade-docs:export]", e);
    return Response.json({ error: e instanceof Error && !e.message.includes("prisma") ? e.message : "导出失败" }, { status: 400 });
  }
}
