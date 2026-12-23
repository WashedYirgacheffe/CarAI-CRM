import { capabilitiesPayload, jsonOk } from "@/server/api-v1";

export async function GET() {
  return jsonOk(capabilitiesPayload());
}
