"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ClipboardPaste, TriangleAlert } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel, FieldSeparator } from "@/components/ui/field";
import { NativeSelect } from "@/components/native-select";
import { FieldErrors, FieldHelp, FormMessage } from "@/components/form-bits";
import { AvatarUpload } from "@/components/crm/avatar-upload";
import { useActionForm } from "@/hooks/use-action-form";
import {
  COUNTRIES,
  CUSTOMER_GRADES,
  CUSTOMER_SOURCES,
  CUSTOMER_TYPES,
  GRADE_META,
  formatCustomerRemark,
  parseCustomerRemark,
} from "@/lib/crm";
import { checkDuplicateAction, createCustomerAction, updateCustomerAction, type DuplicateHit } from "@/app/(app)/customers/actions";

export type CustomerOptionsProp = {
  statuses: { id: string; name: string; color: string }[];
  groups: { id: string; name: string; depth: number }[];
  nameTemplate?: string | null;
};

export type EditableCustomer = {
  id: string;
  name: string;
  grade?: string | null;
  avatarUrl?: string | null;
  companyPending?: boolean;
  country: string | null;
  website: string | null;
  address: string | null;
  source: string | null;
  customerType: string | null;
  mainProducts: string | null;
  annualVolume: string | null;
  remark: string | null;
  statusId: string | null;
  groupId: string | null;
  star: number;
  tags: string[];
};

export type CustomerInitialDraft = {
  name?: string;
  grade?: string | null;
  companyPending?: boolean;
  country?: string | null;
  source?: string | null;
  contactName?: string;
  contactNickname?: string;
  contactWechat?: string;
  remark?: string;
};

/** 新建 / 编辑客户表单（放在 DialogContent 里用） */
export function CustomerForm({
  customer,
  options,
  initialDraft,
  onDone,
  onCreated,
}: {
  customer?: EditableCustomer;
  options: CustomerOptionsProp;
  initialDraft?: CustomerInitialDraft;
  onDone: () => void;
  /** 传入后新建成功不自动跳转详情页，交由调用方处理（例如微信工作台自动关联会话） */
  onCreated?: (customerId: string) => void | Promise<void>;
}) {
  const router = useRouter();
  const isNew = !customer;
  const [state, submit, pending] = useActionForm(isNew ? createCustomerAction : updateCustomerAction, async (_f, r) => {
    if (isNew && "id" in r && typeof r.id === "string" && r.id) {
      if (onCreated) {
        await onCreated(r.id);
        onDone();
        return;
      }
      onDone();
      router.push(`/customers/${r.id}`);
      return;
    }
    onDone();
  });
  const [dups, setDups] = useState<DuplicateHit[]>([]);

  // 受控关键字段：用于实时预览标准备注串 + 支持一键粘贴备注自动拆分
  const [name, setName] = useState(customer?.name ?? initialDraft?.name ?? "");
  const [companyPending, setCompanyPending] = useState(Boolean(customer?.companyPending ?? initialDraft?.companyPending ?? false));
  const [grade, setGrade] = useState(customer?.grade ?? initialDraft?.grade ?? "");
  const [country, setCountry] = useState(customer?.country ?? initialDraft?.country ?? "");
  const [contactName, setContactName] = useState(initialDraft?.contactName ?? "");
  const [contactNickname, setContactNickname] = useState(initialDraft?.contactNickname ?? "");
  const [contactWechat, setContactWechat] = useState(initialDraft?.contactWechat ?? "");
  const [contactTitle, setContactTitle] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [contactWhatsapp, setContactWhatsapp] = useState("");
  const [quickPaste, setQuickPaste] = useState("");
  const [showPaste, setShowPaste] = useState(false);

  async function check(form: HTMLFormElement | null) {
    if (!form) return;
    const fd = new FormData(form);
    const n = companyPending ? "" : String(fd.get("name") ?? "").trim();
    const website = String(fd.get("website") ?? "").trim();
    const email = String(fd.get("contactEmail") ?? "").trim();
    if (n.length < 2 && !website && !email) return setDups([]);
    setDups(await checkDuplicateAction({ name: n.length >= 2 ? n : undefined, website, email, excludeId: customer?.id }));
  }

  const onBlurCheck = (e: React.FocusEvent<HTMLInputElement>) => check(e.currentTarget.form);

  function applyQuickPaste() {
    const parsed = parseCustomerRemark(quickPaste);
    if (parsed.grade) setGrade(parsed.grade);
    if (parsed.country) setCountry(parsed.country);
    if (parsed.company) {
      setName(parsed.company);
      setCompanyPending(false);
    } else if (parsed.contactName) {
      setCompanyPending(true);
    }
    if (parsed.contactName) setContactName(parsed.contactName);
    if (parsed.nickname) setContactNickname(parsed.nickname);
    setShowPaste(false);
  }

  const previewRemark = formatCustomerRemark(
    {
      grade,
      country,
      company: name,
      companyPending,
      contactName: isNew ? contactName : undefined,
      nickname: isNew ? contactNickname : undefined,
    },
    options.nameTemplate,
  );

  return (
    <form onSubmit={submit}>
      <DialogHeader>
        <div className="flex items-center justify-between gap-2 pr-6">
          <DialogTitle>{isNew ? "新建客户" : "编辑客户资料"}</DialogTitle>
          {isNew && (
            <Button type="button" size="xs" variant="ghost" className="text-primary" onClick={() => setShowPaste((v) => !v)}>
              <ClipboardPaste className="size-3.5" />
              {showPaste ? "收起识别" : "粘贴微信备注拆分"}
            </Button>
          )}
        </div>
      </DialogHeader>
      {customer && <input type="hidden" name="id" value={customer.id} />}
      <FieldGroup className="max-h-[68vh] gap-4 overflow-y-auto py-4 pr-1">
        <FormMessage state={state} />

        {isNew && showPaste && (
          <div className="space-y-2 rounded-lg border border-primary/25 bg-primary/5 p-3">
            <p className="text-xs font-medium text-foreground">粘贴外贸微信备注，自动拆分为等级、国家、公司和联系人</p>
            <div className="flex gap-2">
              <Input
                value={quickPaste}
                onChange={(e) => setQuickPaste(e.target.value)}
                placeholder="如：D. 澳大利亚 AU-WERK AESTHETICS-Taryn McLaren-Taryn"
                className="h-8 bg-background text-xs"
              />
              <Button type="button" size="sm" className="h-8 shrink-0" onClick={applyQuickPaste} disabled={!quickPaste.trim()}>
                拆分填入
              </Button>
            </div>
          </div>
        )}

        {dups.length > 0 && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            <p className="mb-1 flex items-center gap-1.5 font-medium">
              <TriangleAlert className="size-4" /> 可能是重复客户
            </p>
            <ul className="space-y-0.5">
              {dups.map((d) => (
                <li key={d.id}>
                  {d.visible ? (
                    <Link href={`/customers/${d.id}`} className="underline underline-offset-2" target="_blank">
                      {d.name}
                    </Link>
                  ) : (
                    d.name
                  )}
                  <span className="text-amber-800/80">
                    {" "}
                    · {d.reason} · {d.inPool ? "在公海中，可领取" : `负责人 ${d.ownerName ?? "—"}`}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <Field>
          <FieldLabel>客户头像 / Logo</FieldLabel>
          <AvatarUpload
            name="avatarUrl"
            defaultValue={customer?.avatarUrl}
            displayName={name || contactName || contactNickname}
            shape="rounded"
          />
        </Field>

        <Field>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <FieldLabel htmlFor="c-name">{companyPending ? "公司名称（暂未获取，可留空）" : "公司名称"}</FieldLabel>
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
              <Checkbox
                name="companyPending"
                checked={companyPending}
                onCheckedChange={(v) => {
                  const next = v === true;
                  setCompanyPending(next);
                  if (next) setDups([]);
                }}
              />
              暂不知道公司名（展会先加人）
            </label>
          </div>
          <Input
            id="c-name"
            name="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required={!companyPending}
            autoFocus={!companyPending}
            placeholder={companyPending ? "留空则先用联系人姓名占位，后续问到再补" : "如 WERK AESTHETICS"}
            onBlur={onBlurCheck}
          />
          <FieldErrors state={state} name="name" />
        </Field>

        {/* 当暂不知道公司名时，把主联系人提前到最前面，符合展会先加人的录入顺序；所有联系人字段均受控，切换不丢值 */}
        {isNew && companyPending && (
          <PrimaryContactFields
            state={state}
            contactName={contactName}
            setContactName={setContactName}
            contactNickname={contactNickname}
            setContactNickname={setContactNickname}
            contactWechat={contactWechat}
            setContactWechat={setContactWechat}
            contactTitle={contactTitle}
            setContactTitle={setContactTitle}
            contactEmail={contactEmail}
            setContactEmail={setContactEmail}
            contactPhone={contactPhone}
            setContactPhone={setContactPhone}
            contactWhatsapp={contactWhatsapp}
            setContactWhatsapp={setContactWhatsapp}
            requiredContact
            onBlurCheck={onBlurCheck}
          />
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="c-grade">客户等级</FieldLabel>
            <NativeSelect id="c-grade" name="grade" value={grade} onChange={(e) => setGrade(e.target.value)}>
              <option value="">未分级</option>
              {CUSTOMER_GRADES.map((g) => (
                <option key={g} value={g}>
                  {GRADE_META[g].label}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="c-country">国家 / 地区</FieldLabel>
            <NativeSelect id="c-country" name="country" value={country} onChange={(e) => setCountry(e.target.value)}>
              <option value="">未填写</option>
              {COUNTRIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name} ({c.code})
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="c-website">官网</FieldLabel>
            <Input id="c-website" name="website" defaultValue={customer?.website ?? ""} placeholder="example.com" onBlur={onBlurCheck} />
          </Field>
          <Field>
            <FieldLabel htmlFor="c-status">客户状态</FieldLabel>
            <NativeSelect id="c-status" name="statusId" defaultValue={customer?.statusId ?? options.statuses[0]?.id ?? ""}>
              <option value="">无</option>
              {options.statuses.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="c-group">客户分组</FieldLabel>
            <NativeSelect id="c-group" name="groupId" defaultValue={customer?.groupId ?? ""}>
              <option value="">未分组</option>
              {options.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {"　".repeat(g.depth) + g.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="c-source">客户来源</FieldLabel>
            <NativeSelect id="c-source" name="source" defaultValue={customer?.source ?? initialDraft?.source ?? ""}>
              <option value="">未填写</option>
              {CUSTOMER_SOURCES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="c-type">客户类型</FieldLabel>
            <NativeSelect id="c-type" name="customerType" defaultValue={customer?.customerType ?? ""}>
              <option value="">未填写</option>
              {CUSTOMER_TYPES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="c-star">星级</FieldLabel>
            <NativeSelect id="c-star" name="star" defaultValue={String(customer?.star ?? 0)}>
              {[0, 1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n ? "★".repeat(n) : "未评级"}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="c-volume">年采购额</FieldLabel>
            <Input id="c-volume" name="annualVolume" defaultValue={customer?.annualVolume ?? ""} placeholder="如 USD 50万-100万" />
          </Field>
        </div>
        <Field>
          <FieldLabel htmlFor="c-products">主营产品</FieldLabel>
          <Input id="c-products" name="mainProducts" defaultValue={customer?.mainProducts ?? ""} />
        </Field>
        <Field>
          <FieldLabel htmlFor="c-tags">标签</FieldLabel>
          <Input id="c-tags" name="tags" defaultValue={customer?.tags.join("，") ?? ""} placeholder="用逗号分隔，如：展会客户，高意向" />
        </Field>
        <Field>
          <FieldLabel htmlFor="c-address">地址</FieldLabel>
          <Input id="c-address" name="address" defaultValue={customer?.address ?? ""} />
        </Field>
        <Field>
          <FieldLabel htmlFor="c-remark">备注</FieldLabel>
          <Textarea id="c-remark" name="remark" defaultValue={customer?.remark ?? initialDraft?.remark ?? ""} rows={2} />
        </Field>

        {isNew && !companyPending && (
          <PrimaryContactFields
            state={state}
            contactName={contactName}
            setContactName={setContactName}
            contactNickname={contactNickname}
            setContactNickname={setContactNickname}
            contactWechat={contactWechat}
            setContactWechat={setContactWechat}
            contactTitle={contactTitle}
            setContactTitle={setContactTitle}
            contactEmail={contactEmail}
            setContactEmail={setContactEmail}
            contactPhone={contactPhone}
            setContactPhone={setContactPhone}
            contactWhatsapp={contactWhatsapp}
            setContactWhatsapp={setContactWhatsapp}
            onBlurCheck={onBlurCheck}
          />
        )}

        {previewRemark && (
          <div className="rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-xs">
            <div className="text-muted-foreground">标准识别名 / 推荐微信备注预览</div>
            <div className="mt-0.5 font-mono text-foreground break-all">{previewRemark}</div>
          </div>
        )}
      </FieldGroup>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          取消
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "保存中…" : isNew ? "创建客户" : "保存"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function PrimaryContactFields({
  state,
  contactName,
  setContactName,
  contactNickname,
  setContactNickname,
  contactWechat,
  setContactWechat,
  contactTitle,
  setContactTitle,
  contactEmail,
  setContactEmail,
  contactPhone,
  setContactPhone,
  contactWhatsapp,
  setContactWhatsapp,
  requiredContact = false,
  onBlurCheck,
}: {
  state: Parameters<typeof FieldErrors>[0]["state"];
  contactName: string;
  setContactName: (v: string) => void;
  contactNickname: string;
  setContactNickname: (v: string) => void;
  contactWechat: string;
  setContactWechat: (v: string) => void;
  contactTitle: string;
  setContactTitle: (v: string) => void;
  contactEmail: string;
  setContactEmail: (v: string) => void;
  contactPhone: string;
  setContactPhone: (v: string) => void;
  contactWhatsapp: string;
  setContactWhatsapp: (v: string) => void;
  requiredContact?: boolean;
  onBlurCheck: (e: React.FocusEvent<HTMLInputElement>) => void;
}) {
  return (
    <>
      <FieldSeparator>{requiredContact ? "主联系人（先记人名和微信，公司名后续补）" : "主联系人"}</FieldSeparator>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="c-cname">联系人全名</FieldLabel>
          <Input
            id="c-cname"
            name="contactName"
            value={contactName}
            onChange={(e) => setContactName(e.target.value)}
            required={requiredContact && !contactNickname.trim()}
            autoFocus={requiredContact}
            placeholder="如 Taryn McLaren"
          />
          <FieldErrors state={state} name="contactName" />
        </Field>
        <Field>
          <FieldLabel htmlFor="c-cnick">常用称呼 / 微信名</FieldLabel>
          <Input
            id="c-cnick"
            name="contactNickname"
            value={contactNickname}
            onChange={(e) => setContactNickname(e.target.value)}
            placeholder="如 Taryn"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="c-cwechat">微信号</FieldLabel>
          <Input
            id="c-cwechat"
            name="contactWechat"
            value={contactWechat}
            onChange={(e) => setContactWechat(e.target.value)}
            placeholder="WeChat ID"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="c-ctitle">职位</FieldLabel>
          <Input
            id="c-ctitle"
            name="contactTitle"
            value={contactTitle}
            onChange={(e) => setContactTitle(e.target.value)}
            placeholder="如 Purchasing Manager"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="c-cemail" className="flex items-center gap-1.5">
            邮箱
            <FieldHelp text="使用企业域名邮箱时会自动参与查重。" />
          </FieldLabel>
          <Input
            id="c-cemail"
            name="contactEmail"
            type="email"
            value={contactEmail}
            onChange={(e) => setContactEmail(e.target.value)}
            onBlur={onBlurCheck}
          />
          <FieldErrors state={state} name="contactEmail" />
        </Field>
        <Field>
          <FieldLabel htmlFor="c-cphone">电话</FieldLabel>
          <Input id="c-cphone" name="contactPhone" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} />
        </Field>
        <Field className="sm:col-span-2">
          <FieldLabel htmlFor="c-cwa">WhatsApp</FieldLabel>
          <Input
            id="c-cwa"
            name="contactWhatsapp"
            value={contactWhatsapp}
            onChange={(e) => setContactWhatsapp(e.target.value)}
            placeholder="带国家区号，如 +1 555 123 4567"
          />
        </Field>
      </div>
    </>
  );
}
