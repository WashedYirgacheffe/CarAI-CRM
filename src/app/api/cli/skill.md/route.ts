import { buildCarcrmSkillMd, resolveCliBaseUrl } from "@/lib/carcrm-skill";

export function GET(req: Request) {
  const baseUrl = resolveCliBaseUrl(req);
  const md = buildCarcrmSkillMd(baseUrl);
  return new Response(md, {
    status: 200,
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "cache-control": "public, max-age=60",
    },
  });
}
