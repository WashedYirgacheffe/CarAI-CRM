import { jsonOk, requireV1Auth, runV1Query } from "@/server/api-v1";

export async function GET() {
  const auth = await requireV1Auth("read");
  if ("error" in auth) return auth.error;
  const r = await runV1Query(auth.user, "me");
  if (!r.ok) return Response.json({ ok: false, message: r.message }, { status: r.status ?? 400 });
  return jsonOk({ ok: true, ...(r.data as Record<string, unknown>) });
}
