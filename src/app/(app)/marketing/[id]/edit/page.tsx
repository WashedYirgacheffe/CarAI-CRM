import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { can, requirePermission } from "@/server/auth";
import { aiConfigured } from "@/server/ai";
import { tenantDb } from "@/server/db";
import { inScope } from "@/server/scope";
import { SequenceEditor } from "../../sequence-editor";

export const metadata: Metadata = { title: "编辑营销序列" };

export default async function EditSequencePage({ params }: PageProps<"/marketing/[id]/edit">) {
  const user = await requirePermission("mail.use");
  const { id } = await params;
  const db = tenantDb(user.tenantId);
  const seq = await db.mailSequence.findFirst({ where: { id }, include: { steps: { orderBy: { sort: "asc" } } } });
  if (!seq || !(await inScope(user, seq.ownerId))) notFound();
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
  // 别人的序列（主管查看下属）发件邮箱不在自己名下，也列出来
  if (!accounts.some((a) => a.id === seq.accountId)) {
    const a = await db.mailAccount.findFirst({ where: { id: seq.accountId }, select: { id: true, email: true, displayName: true } });
    if (a) accounts.unshift(a);
  }
  return (
    <>
      <PageHeader title="编辑营销序列" description="修改后，进行中的收件人按新内容和节奏继续发送后续邮件" />
      <SequenceEditor
        accounts={accounts}
        senderName={accounts.find((a) => a.id === seq.accountId)?.displayName || user.name}
        aiEnabled={can(user, "ai.use") && aiConfigured()}
        categories={categories.map((c) => ({ id: c.id, name: c.name, count: c._count.products }))}
        products={products}
        sequence={{
          id: seq.id,
          name: seq.name,
          accountId: seq.accountId,
          dailyLimit: seq.dailyLimit,
          workHours: seq.workHours,
          stopOnReply: seq.stopOnReply,
          unopenedFallback: seq.unopenedFallback,
          unopenedDelayDays: seq.unopenedDelayDays,
          unopenedMaxSends: seq.unopenedMaxSends,
          steps: seq.steps.map((s) => ({ delayDays: s.delayDays, subject: s.subject, body: s.body })),
        }}
      />
    </>
  );
}
