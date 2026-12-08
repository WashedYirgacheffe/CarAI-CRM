import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PrintToolbar } from "@/components/crm/print-toolbar";
import { TradeDocView } from "@/components/trade-docs/doc-render";
import { docTitle } from "@/lib/trade-docs/schema";
import { requireUser } from "@/server/auth";
import { canUseTradeDocs, getTradeDoc } from "@/server/trade-docs";

export async function generateMetadata({ params }: PageProps<"/print/trade-docs/[id]">): Promise<Metadata> {
  const { id } = await params;
  const user = await requireUser();
  if (!canUseTradeDocs(user)) return { title: { absolute: "Document" } };
  const d = await getTradeDoc(user, id);
  return { title: { absolute: d ? docTitle(d.type, d.data) : "Document" } };
}

export default async function PrintTradeDocPage({ params }: PageProps<"/print/trade-docs/[id]">) {
  const { id } = await params;
  const user = await requireUser();
  if (!canUseTradeDocs(user)) notFound();
  const d = await getTradeDoc(user, id);
  if (!d) notFound();
  return (
    <>
      <PrintToolbar backHref={`/doc?id=${id}`} hint="黄色占位在打印时自动隐藏；卖方抬头、公章和签名在「设置 → 单据设置」维护" />
      <TradeDocView type={d.type} data={d.data} />
    </>
  );
}
