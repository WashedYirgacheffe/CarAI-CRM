import bundle from "@/generated/carcrm-cli-bundle";

export const dynamic = "force-static";

export function GET() {
  return new Response(bundle, {
    status: 200,
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "public, max-age=60",
      "x-content-type-options": "nosniff",
    },
  });
}
