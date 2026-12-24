/** 站内通知类型元数据：前后端共用 */

export type NotificationTypeKey =
  | "sequence_activated"
  | "task_due"
  | "approval"
  | "payment_overdue"
  | "pool_warn"
  | "matrix_drop"
  | "system";

export const NOTIFICATION_TYPES: Record<string, { label: string; color: "emerald" | "amber" | "violet" | "rose" | "blue" | "slate" }> = {
  sequence_activated: { label: "客户激活", color: "emerald" },
  task_due: { label: "跟进提醒", color: "amber" },
  approval: { label: "审批通知", color: "violet" },
  payment_overdue: { label: "逾期催款", color: "rose" },
  pool_warn: { label: "公海预警", color: "amber" },
  matrix_drop: { label: "账号掉线", color: "rose" },
  system: { label: "系统通知", color: "blue" },
};

export function notificationTypeMeta(type: string | null | undefined) {
  return (type && NOTIFICATION_TYPES[type]) || NOTIFICATION_TYPES.system;
}

export function notificationTag(id: string) {
  return `crm-notif-${id}`;
}
