"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { ImageUpload } from "@/components/crm/image-upload";
import { FieldErrors, FieldHelp, FormMessage } from "@/components/form-bits";
import { useActionForm } from "@/hooks/use-action-form";
import { CURRENCIES, formatDateTime } from "@/lib/crm";
import { saveDocSettingsAction, saveRatesAction } from "../business-actions";

type DocDefaults = {
  name: string;
  docCompanyName: string;
  docAddress: string;
  docPhone: string;
  docEmail: string;
  docWebsite: string;
  docBankInfo: string;
  docLogoUrl: string;
  docStampUrl: string;
  docSignatureUrl: string;
  docSalesContact: string;
  docQuotationTerms: string;
  quotationValidDays: number;
};

const BANK_PLACEHOLDER = `Beneficiary: ...
Bank Name: ...
Bank Address: ...
Account No.: ...
SWIFT Code: ...`;

const TERMS_PLACEHOLDER = `1. Prices are valid for 30 days.
2. Samples available upon request.
3. Packing: standard export carton.`;

export function DocSettingsForm({ defaults: d }: { defaults: DocDefaults }) {
  const [state, submit, pending] = useActionForm(saveDocSettingsAction);
  return (
    <form onSubmit={submit} className="surface p-6">
      <FieldGroup>
        <FormMessage state={state} />
        <h2 className="font-medium">单据抬头（英文）</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field className="sm:col-span-2">
            <FieldLabel htmlFor="ds-name" className="flex items-center gap-1.5">
              公司英文名
              <FieldHelp text={`不填则默认使用企业名称「${d.name}」。`} />
            </FieldLabel>
            <Input id="ds-name" name="docCompanyName" defaultValue={d.docCompanyName} placeholder={d.name} />
          </Field>
          <Field className="sm:col-span-2">
            <FieldLabel htmlFor="ds-addr">地址</FieldLabel>
            <Textarea id="ds-addr" name="docAddress" defaultValue={d.docAddress} rows={2} />
          </Field>
          <Field>
            <FieldLabel htmlFor="ds-phone">电话</FieldLabel>
            <Input id="ds-phone" name="docPhone" defaultValue={d.docPhone} />
          </Field>
          <Field>
            <FieldLabel htmlFor="ds-email">邮箱</FieldLabel>
            <Input id="ds-email" name="docEmail" defaultValue={d.docEmail} />
          </Field>
          <Field className="sm:col-span-2">
            <FieldLabel htmlFor="ds-web">网站</FieldLabel>
            <Input id="ds-web" name="docWebsite" defaultValue={d.docWebsite} />
          </Field>
        </div>
        <Field>
          <FieldLabel htmlFor="ds-bank" className="flex items-center gap-1.5">
            收款银行信息
            <FieldHelp text="原样打印在报价单和形式发票（PI）底部。" />
          </FieldLabel>
          <Textarea id="ds-bank" name="docBankInfo" defaultValue={d.docBankInfo} rows={5} placeholder={BANK_PLACEHOLDER} />
        </Field>
        <h2 className="pt-2 font-medium">公司 Logo、电子公章与签字</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field>
            <FieldLabel className="flex items-center gap-1.5">
              公司 Logo
              <FieldHelp text="可选，显示在单据抬头顶部。" />
            </FieldLabel>
            <ImageUpload name="docLogoUrl" defaultValue={d.docLogoUrl} />
          </Field>
          <Field>
            <FieldLabel className="flex items-center gap-1.5">
              电子公章（透明底 PNG）
              <FieldHelp text="叠加显示在 PI / CI / PL / 证明签章处。" />
            </FieldLabel>
            <ImageUpload name="docStampUrl" defaultValue={d.docStampUrl} />
          </Field>
          <Field>
            <FieldLabel className="flex items-center gap-1.5">
              默认手写签名（透明底 PNG）
              <FieldHelp text="显示在电子公章旁。" />
            </FieldLabel>
            <ImageUpload name="docSignatureUrl" defaultValue={d.docSignatureUrl} />
          </Field>
        </div>
        <Field>
          <FieldLabel htmlFor="ds-sales-contact" className="flex items-center gap-1.5">
            业务员底部联系行
            <FieldHelp text="显示在形式发票（PI）右下角的业务员邮箱、联系人与电话行。" />
          </FieldLabel>
          <Input
            id="ds-sales-contact"
            name="docSalesContact"
            defaultValue={d.docSalesContact}
            placeholder="Mail: sales@example.com / Contact: Alex / Tel: +86-13800000000 (WeChat/WhatsApp)"
          />
        </Field>
        <h2 className="pt-2 font-medium">报价默认值</h2>
        <Field>
          <FieldLabel htmlFor="ds-days" className="flex items-center gap-1.5">
            默认有效期（天）
            <FieldHelp text="新建报价单时自动填入有效期至；填 0 表示不自动填充。" />
          </FieldLabel>
          <Input id="ds-days" name="quotationValidDays" type="number" min={0} max={365} defaultValue={d.quotationValidDays} className="w-32" />
          <FieldErrors state={state} name="quotationValidDays" />
        </Field>
        <Field>
          <FieldLabel htmlFor="ds-terms" className="flex items-center gap-1.5">
            默认条款
            <FieldHelp text="新建报价单和订单时自动带入，可在单据内单独修改。" />
          </FieldLabel>
          <Textarea id="ds-terms" name="docQuotationTerms" defaultValue={d.docQuotationTerms} rows={5} placeholder={TERMS_PLACEHOLDER} />
        </Field>
        <div>
          <Button type="submit" disabled={pending}>
            {pending ? "保存中…" : "保存单据抬头"}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}

export function RatesForm({ rates, updatedAt, tz }: { rates: Record<string, number>; updatedAt: string | null; tz: string }) {
  const [state, submit, pending] = useActionForm(saveRatesAction);
  return (
    <form onSubmit={submit} className="self-start surface p-6">
      <FieldGroup className="gap-4">
        <div className="flex items-center gap-1.5">
          <h2 className="font-medium">汇率</h2>
          <FieldHelp text="1 单位外币折合人民币。单据保存时记下当时汇率，之后调整不影响历史单据。" />
        </div>
        <FormMessage state={state} />
        {CURRENCIES.filter((c) => c !== "CNY").map((c) => (
          <Field key={c} orientation="horizontal" className="items-start">
            <FieldLabel htmlFor={`rate-${c}`} className="w-20 shrink-0 pt-2 tabular-nums">
              1 {c} =
            </FieldLabel>
            <div className="flex-1">
              <div className="flex items-center gap-2">
                <Input id={`rate-${c}`} name={c} type="number" min={0} step="any" defaultValue={rates[c] ?? ""} className="tabular-nums" required />
                <span className="text-sm text-muted-foreground">CNY</span>
              </div>
              <FieldErrors state={state} name={c} />
            </div>
          </Field>
        ))}
        {updatedAt && <p className="text-xs text-muted-foreground">最近更新：{formatDateTime(updatedAt, tz)}</p>}
        <div>
          <Button type="submit" variant="outline" disabled={pending}>
            {pending ? "保存中…" : "保存汇率"}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}
