import type { Config, Tier } from "./types";

export interface LocalClock {
  date: string;
  weekday: string;
  hour: number;
  minute: number;
}

export function getConfig(env: {
  BOT_CHAT_ID: string;
  BOT_THREAD_ID: string;
  BOT_TIMEZONE: string;
  DELIVERY_TIME: string;
  PRICE_THRESHOLD_VND: string;
  SHEET_CSV_URL: string;
}): Config {
  const [hourText, minuteText] = (env.DELIVERY_TIME || "").split(":");
  const deliveryHour = Number(hourText);
  const deliveryMinute = Number(minuteText);
  const threadId = Number(env.BOT_THREAD_ID);
  const priceThreshold = Number(env.PRICE_THRESHOLD_VND);
  if (!env.BOT_CHAT_ID || !env.SHEET_CSV_URL || !env.BOT_TIMEZONE || !Number.isInteger(threadId) ||
      !Number.isInteger(deliveryHour) || !Number.isInteger(deliveryMinute) || !Number.isFinite(priceThreshold)) {
    throw new Error("Worker configuration is incomplete or invalid");
  }
  return {
    chatId: env.BOT_CHAT_ID,
    threadId,
    timezone: env.BOT_TIMEZONE,
    deliveryHour,
    deliveryMinute,
    priceThreshold,
    sheetCsvUrl: env.SHEET_CSV_URL
  };
}

export function localClock(now: number, timezone: string): LocalClock {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    weekday: "short"
  }).formatToParts(new Date(now));
  const value = (type: string) => parts.find((part) => part.type === type)?.value;
  const year = value("year");
  const month = value("month");
  const day = value("day");
  const hour = Number(value("hour"));
  const minute = Number(value("minute"));
  const weekday = value("weekday");
  if (!year || !month || !day || !weekday || !Number.isInteger(hour) || !Number.isInteger(minute)) {
    throw new Error("Could not determine local time");
  }
  return { date: `${year}-${month}-${day}`, weekday: weekday.toUpperCase(), hour, minute };
}

export function mondayOf(localDate: string): string {
  const [year, month, day] = localDate.split("-").map(Number);
  if (!year || !month || !day) throw new Error("Invalid local date");
  const utc = new Date(Date.UTC(year, month - 1, day));
  const mondayOffset = (utc.getUTCDay() + 6) % 7;
  utc.setUTCDate(utc.getUTCDate() - mondayOffset);
  return utc.toISOString().slice(0, 10);
}

export function isWeekday(clock: LocalClock): boolean {
  return ["MON", "TUE", "WED", "THU", "FRI"].includes(clock.weekday);
}

export function isDeliveryDue(clock: LocalClock, config: Config): boolean {
  return isWeekday(clock) &&
    (clock.hour > config.deliveryHour || (clock.hour === config.deliveryHour && clock.minute >= config.deliveryMinute));
}

export function stableOffset(userId: string, tier: Tier, weekStart: string, length: number): number {
  if (length <= 0) return 0;
  let hash = 2166136261;
  for (const char of `${userId}|${tier}|${weekStart}`) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % length;
}

export function shortId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}

export function html(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
