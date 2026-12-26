import { can, getCurrentUser } from "@/server/auth";
import { getCustomerForUser } from "@/server/customers";
import { canUseTradeDocs } from "@/server/trade-docs";
import { saveFile } from "@/server/files";
import { officeAvailable, officeToPdf } from "@/server/office";
import { getObject, putObject, serveObject } from "@/server/storage";

const MIME = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
} as const;

const cleanName = (s: string | null, fallback: string) => (s || fallback).replace(/[\\/:*?"<>|\r\n]+/g, "_").slice(0, 160);

async function guard(key: string | null) {
  const user = await getCurrentUser();
  if (!user) return { error: new Response("请先登录", { status: 401 }) } as const;
  if (!canUseTradeDocs(user) || !can(user, "ai.use")) return { error: new Response("没有权限", { status: 403 }) } as const;
  if (!key || !key.startsWith(`${user.tenantId}/doc-fill/out-`) || key.includes("..")) return { error: new Response("文件不存在", { status: 404 }) } as const;
  return { user } as const;
}

/** 下载直填生成的文件：原格式（.xlsx / .docx）或转 PDF */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const key = url.searchParams.get("key");
  const g = await guard(key);
  if ("error" in g) return g.error;
  const format = key!.endsWith(".docx") ? "docx" : "xlsx";
  const name = cleanName(url.searchParams.get("name"), `已填写.${format}`);
  if (url.searchParams.get("as") === "pdf") {
    if (!officeAvailable()) return new Response("服务器没有安装 PDF 转换组件", { status: 501 });
    const pdfKey = `${key!}.pdf`;
    let pdf: Buffer | null = await getObject(pdfKey).catch(() => null);
    if (!pdf) {
      pdf = await officeToPdf(await getObject(key!), name);
      if (pdf) await putObject(pdfKey, pdf, { contentType: "application/pdf", size: pdf.length }).catch(() => {});
    }
    if (!pdf) return new Response("PDF 转换失败，请下载原文件", { status: 500 });
    const pdfName = name.replace(/\.(xlsx|docx)$/i, "") + ".pdf";
    const disp = url.searchParams.get("inline") === "1" ? "inline" : "attachment";
    return new Response(new Uint8Array(pdf), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `${disp}; filename*=UTF-8''${encodeURIComponent(pdfName)}`,
        "cache-control": "private, max-age=300",
      },
    });
  }
  return serveObject(key!, { contentType: MIME[format], filename: name, download: true, cache: "private, no-store" });
}

/** 存到客户文件（CRM 文件库） */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { key?: string; name?: string; customerId?: string | null } | null;
  const g = await guard(body?.key ?? null);
  if ("error" in g) return g.error;
  if (g.user.apiToken?.readonly) return Response.json({ error: "只读令牌无权归档文件" }, { status: 403 });
  const rawCustId = typeof body?.customerId === "string" ? body.customerId.trim() : "";
  if (!rawCustId) {
    return Response.json({ error: "请先选择要归档的目标客户" }, { status: 400 });
  }
  const found = await getCustomerForUser(g.user, rawCustId);
  if (!found) return Response.json({ error: "目标客户不存在或无权访问" }, { status: 404 });
  if (!found.access.edit) return Response.json({ error: "没有编辑该客户的权限，无法归档到其客户文件" }, { status: 403 });

  const format = body!.key!.endsWith(".docx") ? "docx" : "xlsx";
  const name = cleanName(body?.name ?? null, `已填写.${format}`);
  try {
    const buffer = await getObject(body!.key!);
    const file = await saveFile(g.user, {
      customerId: found.customer.id,
      name,
      mime: MIME[format],
      buffer,
      source: "doc-fill",
    });
    return Response.json({ ok: true, id: file.id, fileName: file.name });
  } catch (e) {
    console.error("[doc-fill:archive]", e);
    return Response.json({ error: "归档失败，文件可能已失效，请重新生成" }, { status: 404 });
  }
}
