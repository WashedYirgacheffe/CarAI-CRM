"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/native-select";
import { FieldErrors, FormMessage } from "@/components/form-bits";
import { useActionForm } from "@/hooks/use-action-form";
import { DEFAULT_CUSTOMER_NAME_TEMPLATE, formatCustomerRemark } from "@/lib/crm";
import { updateCompanyAction } from "../actions";

const CURRENCIES = ["USD", "EUR", "CNY", "GBP", "JPY", "AUD", "CAD", "HKD"];
const TIMEZONES = ["Asia/Shanghai", "Asia/Hong_Kong", "Asia/Singapore", "Europe/London", "America/New_York", "UTC"];

const SAMPLE_CUSTOMER = {
  grade: "D",
  country: "AU",
  company: "WERK AESTHETICS",
  contactName: "Taryn McLaren",
  nickname: "Taryn",
};

export function CompanyForm({
  defaults,
}: {
  defaults: { name: string; defaultCurrency: string; timezone: string; customerNameTemplate: string };
}) {
  const [state, action, pending] = useActionForm(updateCompanyAction);
  const [tpl, setTpl] = useState(defaults.customerNameTemplate);
  const preview = formatCustomerRemark(SAMPLE_CUSTOMER, tpl || DEFAULT_CUSTOMER_NAME_TEMPLATE);

  return (
    <form onSubmit={action} className="max-w-lg surface p-6">
      <FieldGroup>
        <FormMessage state={state} />
        <Field>
          <FieldLabel htmlFor="name">企业名称</FieldLabel>
          <Input id="name" name="name" defaultValue={defaults.name} required />
          <FieldErrors state={state} name="name" />
        </Field>
        <Field>
          <FieldLabel htmlFor="defaultCurrency">默认币种</FieldLabel>
          <NativeSelect id="defaultCurrency" name="defaultCurrency" defaultValue={defaults.defaultCurrency}>
            {CURRENCIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </NativeSelect>
          <FieldDescription>新建报价单、订单时默认使用。</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="timezone">企业时区</FieldLabel>
          <NativeSelect id="timezone" name="timezone" defaultValue={defaults.timezone}>
            {TIMEZONES.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel htmlFor="customerNameTemplate">客户识别名 / 微信备注模板</FieldLabel>
          <Input
            id="customerNameTemplate"
            name="customerNameTemplate"
            value={tpl}
            onChange={(e) => setTpl(e.target.value)}
            placeholder={DEFAULT_CUSTOMER_NAME_TEMPLATE}
          />
          <FieldDescription>
            留空使用默认模板。可用变量：{"{grade}"}（等级）、{"{countryCn}"}（国家中文）、{"{countryCode}"}（国家码）、{"{company}"}（公司）、
            {"{contactName}"}（联系人）、{"{nickname}"}（称呼）。
          </FieldDescription>
          <div className="mt-1.5 rounded-md border border-border/70 bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
            预览：<span className="font-mono text-foreground">{preview}</span>
          </div>
        </Field>
        <div>
          <Button type="submit" disabled={pending}>
            {pending ? "保存中…" : "保存"}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}
