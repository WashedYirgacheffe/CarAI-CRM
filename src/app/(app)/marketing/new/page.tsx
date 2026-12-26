import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { can, requirePermission } from "@/server/auth";
import { aiConfigured } from "@/server/ai";
import { tenantDb } from "@/server/db";
import { SEQUENCE_PRESETS } from "@/lib/sequences";
import { SequenceEditor } from "../sequence-editor";

export const metadata: Metadata = { title: "新建营销序列" };

export default async function NewSequencePage({ searchParams }: PageProps<"/marketing/new">) {
  const user = await requirePermission("mail.use");
  const db = tenantDb(user.tenantId);
  const canViewProduct = can(user, "product.view");
  const [accounts, categories, products] = await Promise.all([
    db.mailAccount.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "asc" },
      select: { id: true, email: true, displayName: true },
    }),
    canViewProduct
      ? db.productCategory.findMany({
          orderBy: { sort: "asc" },
          select: { id: true, name: true, _count: { select: { products: true } } },
        })
      : Promise.resolve([]),
    canViewProduct
      ? db.product.findMany({
          where: { status: "ACTIVE" },
          orderBy: { updatedAt: "desc" },
          take: 300,
          select: { id: true, sku: true, name: true, nameEn: true, model: true, categoryId: true },
        })
      : Promise.resolve([]),
  ]);
  if (!accounts.length) redirect("/settings/mailboxes");
  const sp = await searchParams;
  const preset = SEQUENCE_PRESETS.find((p) => p.key === sp.preset) ?? SEQUENCE_PRESETS[0];
  return (
    <>
      <PageHeader title="新建营销序列" description="支持多主题按周轮推、未打开自动月度唤醒，客户回复立即停发并提示激活" />
      <SequenceEditor
        accounts={accounts}
        senderName={accounts[0].displayName || user.name}
        aiEnabled={can(user, "ai.use") && aiConfigured()}
        categories={categories.map((c) => ({ id: c.id, name: c.name, count: c._count.products }))}
        products={products}
        sequence={{
          name: sp.preset ? preset.name : "",
          accountId: accounts[0].id,
          dailyLimit: 100,
          workHours: true,
          stopOnReply: true,
          unopenedFallback: preset.unopenedFallback ?? false,
          unopenedDelayDays: preset.unopenedDelayDays ?? 30,
          unopenedMaxSends: preset.unopenedMaxSends ?? 12,
          steps: preset.steps,
        }}
      />
    </>
  );
}
