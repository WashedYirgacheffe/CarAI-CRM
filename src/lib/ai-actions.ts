/** AI 起草、用户确认后才执行的操作（前后端共用的类型） */

export const AI_ACTION_KINDS = [
  "send_whatsapp",
  "send_email",
  "create_quotation",
  "send_quotation",
  "send_product",
  "send_form",
  "create_task",
  "snooze_task",
  "add_followup",
  "create_lead",
  "enroll_sequence",
  "set_sequence_status",
  // 客户、等级、头像与联系人
  "create_customer",
  "update_customer",
  "set_customer_grade",
  "set_customer_avatar",
  "claim_customers",
  "delete_customer",
  "transfer_customer",
  "release_customer",
  "save_contact",
  "delete_contact",
  // 线索（单个 + 批量 + 入池规则）
  "update_lead",
  "set_lead_status",
  "convert_lead",
  "delete_lead",
  "claim_leads",
  "assign_leads",
  "unassign_leads",
  "batch_set_lead_status",
  "batch_convert_leads",
  "batch_update_leads_meta",
  "batch_delete_leads",
  "update_lead_intake_rules",
  "rescan_mail_leads",
  // 日程、单据、商机、产品、回款、发货
  "complete_task",
  "delete_task",
  "set_quotation_status",
  "delete_quotation",
  "set_order_status",
  "delete_order",
  "record_payment",
  "save_shipment",
  "set_shipment_status",
  "create_opportunity",
  "update_opportunity",
  "move_opportunity",
  "delete_opportunity",
  "create_product",
  "update_product",
  "delete_product",
  // 邮件、社媒私信、审批、个人资料
  "mark_mail_done",
  "reply_social_thread",
  "review_approval",
  "update_profile",
  // 文件（客户资料、WhatsApp 文件、邮件附件）
  "update_file",
  "delete_file",
  "send_file_whatsapp",
  "save_attachment",
] as const;
export type AiActionKind = (typeof AI_ACTION_KINDS)[number];
export const isAiActionKind = (k: unknown): k is AiActionKind => typeof k === "string" && (AI_ACTION_KINDS as readonly string[]).includes(k);

export type ActionEditField = {
  key: string;
  label: string;
  multiline?: boolean;
  /** 字段编辑控件类型：text / textarea / select / pills（如 S/A/B/C/D）/ number / date */
  type?: "text" | "textarea" | "select" | "pills" | "number" | "date";
  options?: { value: string; label: string }[];
  placeholder?: string;
};

/** 确认卡片：fields 只读展示，edit 里的参数用户可以直接改 */
export type ActionCard = {
  kind: AiActionKind;
  title: string;
  fields: { label: string; value: string }[];
  edit?: ActionEditField[];
  params: Record<string, string>;
  confirm: string;
  /** 会对外发出（消息、邮件、群发）或批量影响数据：按钮用醒目色并多一句提示 */
  outward?: boolean;
  /** 删除这类不可逆的操作：红色提示，要点两次才执行 */
  danger?: boolean;
  /** 不想在这里执行时，去完整页面里改 */
  alt?: { label: string; href: string };
};

export type ActionResult = {
  ok: boolean;
  message: string;
  href?: string;
  hrefLabel?: string;
  /** 执行后产出的主实体 ID，便于卡片联动（例如新建客户后直接显示 S/A/B/C/D 评级条） */
  entityId?: string;
  entityKind?: "customer" | "lead" | "order" | "quotation" | "product";
};
