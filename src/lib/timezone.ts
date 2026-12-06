/**
 * 计算指定 IANA 时区在某时刻相对 UTC 的偏移（分钟，如 Asia/Shanghai = +480）。
 * 优先使用 Intl.DateTimeFormat 的 longOffset；在 Safari 14.1–15.3 等不支持 longOffset 的旧浏览器上
 * 自动回退为基于年/月/日/时/分格式化结果与 UTC 时间戳求差，绝不抛出 RangeError。
 */
export function timezoneOffsetMinutes(timeZone: string, date: Date): number {
  try {
    const label =
      new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
        .formatToParts(date)
        .find((x) => x.type === "timeZoneName")?.value ?? "";
    const m = /GMT([+-])(\d{1,2}):?(\d{2})?/.exec(label);
    if (m) {
      return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
    }
    if (label === "GMT" || label === "UTC") return 0;
  } catch {
    /* Safari < 15.4 不支持 timeZoneName: "longOffset"，走下方通用回退 */
  }

  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(date);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const hour = get("hour") % 24;
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), hour, get("minute"), get("second"));
    // 截断毫秒误差，取最接近整分钟的偏移
    return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60_000);
  } catch {
    return 0;
  }
}

/** 计算目标时区相对本地时区的时差（小时，可含 .5） */
export function timezoneDiffHours(targetTz: string, localTz: string, date: Date): number {
  return (timezoneOffsetMinutes(targetTz, date) - timezoneOffsetMinutes(localTz, date)) / 60;
}
