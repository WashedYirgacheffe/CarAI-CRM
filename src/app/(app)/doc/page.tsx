import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { can, requireUser } from "@/server/auth";
import { aiConfigured } from "@/server/ai";
import { voiceConfigured } from "@/server/ai-voice";
import { listDocTemplates } from "@/server/doc-templates";
import { officeAvailable } from "@/server/office";
import { canUseTradeDocs, getTradeDoc, listTradeDocs, orderPrefillWithMeta, sellerDefaults } from "@/server/trade-docs";
import { emptyDoc, isDocType, type DocData, type DocType } from "@/lib/trade-docs/schema";
import { Workbench } from "./workbench";

export const metadata: Metadata = { title: "AI 单据制作" };

/** AI 单据制作工作台：1:1 精修内置模板 + 企业原版 Excel/Word 模板上传映射导出（暂保持隐藏路由，待验收后挂进导航） */
export default async function DocPage({ searchParams }: PageProps<"/doc">) {
  const user = await requireUser();
  if (!canUseTradeDocs(user)) redirect("/dashboard");
  const sp = await searchParams;
  const s = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: user.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

  const [seller, docs, templates, saved, prefill] = await Promise.all([
    sellerDefaults(user.tenantId),
    listTradeDocs(user),
    listDocTemplates(user.tenantId),
    s("id") ? getTradeDoc(user, s("id")) : null,
    s("order") ? orderPrefillWithMeta(user, s("order")) : null,
  ]);

  let initial: {
    id: string | null;
    setId: string | null;
    orderId: string | null;
    customerId: string | null;
    templateId: string | null;
    type: DocType | null;
    data: DocData;
    chat: unknown;
  };
  if (saved) {
    initial = {
      id: saved.id,
      setId: saved.setId,
      orderId: saved.orderId,
      customerId: saved.customerId,
      templateId: saved.templateId,
      type: saved.type,
      data: saved.data,
      chat: saved.chat,
    };
  } else {
    const t = s("type");
    initial = {
      id: null,
      setId: null,
      orderId: prefill?.orderId ?? null,
      customerId: prefill?.customerId ?? null,
      templateId: null,
      type: isDocType(t) ? t : prefill ? "pi" : null,
      data: { ...emptyDoc(), ...seller, date: today, ...(prefill?.data ?? {}) },
      chat: [],
    };
  }

  const voiceAvailability = voiceConfigured()
    ? "ready"
    : user.isOwner || process.env.NODE_ENV !== "production"
      ? "unconfigured"
      : "off";

  return (
    <Workbench
      initial={initial}
      seller={seller}
      docs={docs}
      templates={templates}
      aiEnabled={can(user, "ai.use") && aiConfigured()}
      voiceAvailability={voiceAvailability}
      voiceStorageKey={`crm-ai:${user.id}`}
      officePdfEnabled={officeAvailable()}
      today={today}
    />
  );
}
