import { jsonErr, requireV1Auth, runV1Action } from "@/server/api-v1";

export async function POST(request: Request) {
  const auth = await requireV1Auth("write");
  if ("error" in auth) return auth.error;
  const body = (await request.json().catch(() => null)) as {
    action?: unknown;
    params?: unknown;
    dryRun?: unknown;
    confirmToken?: unknown;
  } | null;
  const action = typeof body?.action === "string" ? body.action.trim() : "";
  if (!action) return jsonErr("请提供 action 名称", 400);
  const params = body?.params && typeof body.params === "object" ? (body.params as Record<string, unknown>) : {};
  const dryRun = body?.dryRun === true || body?.dryRun === "true";
  const confirmToken = typeof body?.confirmToken === "string" ? body.confirmToken.trim() : undefined;
  return runV1Action(auth.user, action, params, { dryRun, confirmToken });
}
