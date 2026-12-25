"use client";

import { useState } from "react";
import { RefreshCw, SlidersHorizontal, X } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { FieldHelp } from "@/components/form-bits";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/native-select";
import { runAction } from "@/hooks/use-action-form";
import { COUNTRIES, countryName } from "@/lib/crm";
import {
  LEAD_INTENT_OPTIONS,
  splitRuleTokens,
  summarizeLeadIntakeRules,
  type LeadIntakeRules,
} from "@/lib/lead-rules";
import { cn } from "@/lib/utils";
import { rescanMailLeadsAction, saveLeadIntakeRulesAction } from "./actions";

type MailboxOption = { id: string; email: string; autoLead: boolean; ownerName: string };
type MemberOption = { id: string; name: string };

/** 线索页顶部的「入池条件」设置按钮 + 弹窗 */
export function LeadRulesButton({
  rules,
  mailboxes,
  members,
  canEdit,
}: {
  rules: LeadIntakeRules;
  mailboxes: MailboxOption[];
  members: MemberOption[];
  canEdit: boolean;
}) {
  const [open, setOpen] = useState(false);
  const customCount =
    (rules.mailIntents.length ? 1 : 0) +
    (rules.includeKeywords.length ? 1 : 0) +
    (rules.excludeKeywords.length ? 1 : 0) +
    (rules.excludeDomains.length ? 1 : 0) +
    (rules.excludeFreeMail ? 1 : 0) +
    (rules.allowedMailboxIds.length ? 1 : 0) +
    (rules.allowedCountries.length ? 1 : 0) +
    (rules.minBodyLength > 0 ? 1 : 0) +
    (!rules.mailEnabled || !rules.formEnabled ? 1 : 0) +
    (rules.defaultOwnerMode !== "source_user" ? 1 : 0);

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)} title={summarizeLeadIntakeRules(rules).join("；")}>
        <SlidersHorizontal />
        入池条件
        {customCount > 0 && (
          <span className="ml-0.5 rounded-full bg-brand-soft px-1.5 py-px text-[11px] font-medium text-brand-ink tabular-nums">
            {customCount}
          </span>
        )}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          {open && (
            <LeadRulesForm
              initial={rules}
              mailboxes={mailboxes}
              members={members}
              canEdit={canEdit}
              onDone={() => setOpen(false)}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function LeadRulesForm({
  initial,
  mailboxes,
  members,
  canEdit,
  onDone,
}: {
  initial: LeadIntakeRules;
  mailboxes: MailboxOption[];
  members: MemberOption[];
  canEdit: boolean;
  onDone: () => void;
}) {
  const [mailEnabled, setMailEnabled] = useState(initial.mailEnabled);
  const [formEnabled, setFormEnabled] = useState(initial.formEnabled);
  const [allowedMailboxIds, setAllowedMailboxIds] = useState<string[]>(initial.allowedMailboxIds);
  const [mailIntents, setMailIntents] = useState<string[]>(initial.mailIntents);
  const [includeKeywords, setIncludeKeywords] = useState(initial.includeKeywords.join(", "));
  const [excludeKeywords, setExcludeKeywords] = useState(initial.excludeKeywords.join(", "));
  const [excludeDomains, setExcludeDomains] = useState(initial.excludeDomains.join(", "));
  const [excludeFreeMail, setExcludeFreeMail] = useState(initial.excludeFreeMail);
  const [minBodyLength, setMinBodyLength] = useState(String(initial.minBodyLength || ""));
  const [allowedCountries, setAllowedCountries] = useState<string[]>(initial.allowedCountries);
  const [countryPick, setCountryPick] = useState("");
  const [defaultOwnerMode, setDefaultOwnerMode] = useState<LeadIntakeRules["defaultOwnerMode"]>(initial.defaultOwnerMode);
  const [defaultOwnerId, setDefaultOwnerId] = useState(initial.defaultOwnerId ?? members[0]?.id ?? "");
  const [dedupeDays, setDedupeDays] = useState(String(initial.dedupeDays));
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);

  const toggleItem = (list: string[], set: (v: string[]) => void, item: string) =>
    set(list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);

  const buildPayload = (): LeadIntakeRules => ({
    mailEnabled,
    formEnabled,
    allowedMailboxIds,
    mailIntents,
    includeKeywords: splitRuleTokens(includeKeywords),
    excludeKeywords: splitRuleTokens(excludeKeywords),
    excludeDomains: splitRuleTokens(excludeDomains, true).map((d) => d.replace(/^@/, "")),
    excludeFreeMail,
    minBodyLength: Math.max(0, Math.min(5000, Math.round(Number(minBodyLength) || 0))),
    allowedCountries,
    defaultOwnerMode,
    defaultOwnerId: defaultOwnerMode === "fixed" ? defaultOwnerId || null : null,
    dedupeDays: Math.max(0, Math.min(365, Math.round(Number(dedupeDays) || 0))),
  });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!canEdit) return;
    setBusy(true);
    const r = await runAction(saveLeadIntakeRulesAction(buildPayload()));
    setBusy(false);
    if (r.ok) onDone();
  }

  async function rescan() {
    setScanning(true);
    await runAction(rescanMailLeadsAction(14));
    setScanning(false);
  }

  return (
    <form onSubmit={save}>
      <DialogHeader>
        <DialogTitle>线索入池范围与条件</DialogTitle>
        <DialogDescription>
          自定义哪些渠道、邮箱、意图、关键词和国家的信息会自动进入线索池，以及默认归属规则。
        </DialogDescription>
      </DialogHeader>

      <FieldGroup className="max-h-[68vh] gap-4 overflow-y-auto py-4 pr-1">
        {/* 1. 接入渠道范围 */}
        <div className="space-y-2 rounded-xl border border-border/70 bg-muted/20 p-3.5">
          <p className="text-xs font-medium text-muted-foreground">接入渠道范围</p>
          <div className="flex flex-wrap gap-5">
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox checked={mailEnabled} disabled={!canEdit} onCheckedChange={(v) => setMailEnabled(v === true)} />
              陌生来信自动入线索
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox checked={formEnabled} disabled={!canEdit} onCheckedChange={(v) => setFormEnabled(v === true)} />
              WhatsApp 询价表单自动入线索
            </label>
          </div>
        </div>

        {/* 2. 邮箱范围 */}
        {mailEnabled && mailboxes.length > 0 && (
          <Field>
            <FieldLabel>限定参与入池的邮箱（不勾选 = 全部已开启自动建线索的邮箱）</FieldLabel>
            <div className="flex flex-wrap gap-2">
              {mailboxes.map((mb) => {
                const on = allowedMailboxIds.includes(mb.id);
                return (
                  <button
                    key={mb.id}
                    type="button"
                    disabled={!canEdit}
                    onClick={() => toggleItem(allowedMailboxIds, setAllowedMailboxIds, mb.id)}
                    className={cn(
                      "rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
                      on ? "border-brand bg-brand-soft text-brand-ink" : "border-border bg-card text-foreground/80 hover:bg-muted",
                    )}
                  >
                    {mb.email}
                    <span className="ml-1 text-muted-foreground">({mb.ownerName})</span>
                  </button>
                );
              })}
            </div>
          </Field>
        )}

        {/* 3. AI 意图过滤 */}
        {mailEnabled && (
          <Field>
            <FieldLabel className="flex items-center gap-1.5">
              限定 AI 邮件意图
              <FieldHelp text="不选表示收到即入池；勾选后仅指定意图（如询盘、询价议价、样品）才入池，推广与通知邮件会被自动拦截。" />
            </FieldLabel>
            <div className="flex flex-wrap gap-1.5">
              {LEAD_INTENT_OPTIONS.map((opt) => {
                const on = mailIntents.includes(opt.value);
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={!canEdit}
                    onClick={() => toggleItem(mailIntents, setMailIntents, opt.value)}
                    className={cn(
                      "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                      on ? "border-brand bg-brand-soft text-brand-ink" : "border-border bg-card text-foreground/75 hover:bg-muted",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </Field>
        )}

        {/* 4. 关键词与域名条件 */}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="lr-inc">必须包含关键词（逗号分隔，留空不限）</FieldLabel>
            <Textarea
              id="lr-inc"
              rows={2}
              disabled={!canEdit}
              value={includeKeywords}
              onChange={(e) => setIncludeKeywords(e.target.value)}
              placeholder="如：quote, price, MOQ, FOB, inquiry, 报价"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="lr-exc">排除关键词（命中则不建线索）</FieldLabel>
            <Textarea
              id="lr-exc"
              rows={2}
              disabled={!canEdit}
              value={excludeKeywords}
              onChange={(e) => setExcludeKeywords(e.target.value)}
              placeholder="如：unsubscribe, invoice, spam, 发票, 推广"
            />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="lr-domains">排除发件域名（逗号分隔）</FieldLabel>
            <Input
              id="lr-domains"
              disabled={!canEdit}
              value={excludeDomains}
              onChange={(e) => setExcludeDomains(e.target.value)}
              placeholder="如：linkedin.com, facebookmail.com"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="lr-minlen">正文最少字数（0 = 不限）</FieldLabel>
            <Input
              id="lr-minlen"
              type="number"
              min={0}
              max={5000}
              disabled={!canEdit}
              value={minBodyLength}
              onChange={(e) => setMinBodyLength(e.target.value)}
              placeholder="0"
            />
          </Field>
        </div>

        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox checked={excludeFreeMail} disabled={!canEdit} onCheckedChange={(v) => setExcludeFreeMail(v === true)} />
          排除常见免费个人邮箱（gmail / yahoo / hotmail / qq / 163 等，仅保留企业域名来信）
        </label>

        {/* 5. 国家范围 */}
        <Field>
          <FieldLabel>限定国家 / 地区范围（留空 = 全部国家/地区）</FieldLabel>
          <div className="flex gap-2">
            <NativeSelect
              value={countryPick}
              disabled={!canEdit}
              onChange={(e) => {
                const code = e.target.value;
                if (code && !allowedCountries.includes(code)) setAllowedCountries([...allowedCountries, code]);
                setCountryPick("");
              }}
              className="max-w-xs"
            >
              <option value="">添加允许入池的国家 / 地区…</option>
              {COUNTRIES.filter((c) => !allowedCountries.includes(c.code)).map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name} ({c.code})
                </option>
              ))}
            </NativeSelect>
          </div>
          {allowedCountries.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {allowedCountries.map((code) => (
                <span key={code} className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-xs">
                  {countryName(code)} ({code})
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => setAllowedCountries(allowedCountries.filter((c) => c !== code))}
                      className="text-muted-foreground hover:text-foreground"
                      aria-label={`移除 ${code}`}
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}
        </Field>

        {/* 6. 默认归属与去重 */}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field>
            <FieldLabel htmlFor="lr-owner-mode">默认归属方式</FieldLabel>
            <NativeSelect
              id="lr-owner-mode"
              disabled={!canEdit}
              value={defaultOwnerMode}
              onChange={(e) => setDefaultOwnerMode(e.target.value as LeadIntakeRules["defaultOwnerMode"])}
            >
              <option value="source_user">归属来源业务员</option>
              <option value="unassigned">统一进入「待分配」池</option>
              <option value="fixed">固定分配给指定成员</option>
            </NativeSelect>
          </Field>
          {defaultOwnerMode === "fixed" && (
            <Field>
              <FieldLabel htmlFor="lr-owner">指定负责人</FieldLabel>
              <NativeSelect id="lr-owner" disabled={!canEdit} value={defaultOwnerId} onChange={(e) => setDefaultOwnerId(e.target.value)}>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          )}
          <Field>
            <FieldLabel htmlFor="lr-dedupe">同邮箱去重窗口（天）</FieldLabel>
            <Input
              id="lr-dedupe"
              type="number"
              min={0}
              max={365}
              disabled={!canEdit}
              value={dedupeDays}
              onChange={(e) => setDedupeDays(e.target.value)}
            />
          </Field>
        </div>
      </FieldGroup>

      <DialogFooter className="flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" disabled={scanning || busy} onClick={() => void rescan()} className="mr-auto">
          <RefreshCw className={cn("size-3.5", scanning && "animate-spin")} />
          {scanning ? "补扫中…" : "按规则补扫近 14 天邮件"}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          {canEdit ? "取消" : "关闭"}
        </Button>
        {canEdit && (
          <Button type="submit" disabled={busy}>
            {busy ? "保存中…" : "保存规则"}
          </Button>
        )}
      </DialogFooter>
    </form>
  );
}
