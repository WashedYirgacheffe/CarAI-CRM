import { jsonErr, jsonOk, requireV1Auth, runV1Query } from "@/server/api-v1";

export async function POST(request: Request) {
  const auth = await requireV1Auth("read");
  if ("error" in auth) return auth.error;
  const body = (await request.json().catch(() => null)) as { query?: unknown; params?: unknown } | null;
  const query = typeof body?.query === "string" ? body.query.trim() : "";
  if (!query) return jsonErr("请提供 query 名称", 400);
  const params = body?.params && typeof body.params === "object" ? (body.params as Record<string, unknown>) : {};
  const r = await runV1Query(auth.user, query, params);
  if (!r.ok) return jsonErr(r.message, r.status ?? 400);
  return jsonOk({ ok: true, query, data: r.data });
}

export async function GET(request: Request) {
  const auth = await requireV1Auth("read");
  if ("error" in auth) return auth.error;
  const url = new URL(request.url);
  const query = (url.searchParams.get("query") ?? url.searchParams.get("q") ?? "").trim();
  if (!query) return jsonErr("请提供 query 参数，例如 ?query=customers.list", 400);
  const params: Record<string, unknown> = {};
  for (const [k, v] of url.searchParams) {
    if (k === "query") continue;
    params[k] = v;
  }
  const r = await runV1Query(auth.user, query, params);
  if (!r.ok) return jsonErr(r.message, r.status ?? 400);
  return jsonOk({ ok: true, query, data: r.data });
}
