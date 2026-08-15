export type Tier = "CHEAP" | "EXPENSIVE";

export interface Env {
  DB: D1Database;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  SHEET_CSV_URL: string;
  BOT_CHAT_ID: string;
  BOT_THREAD_ID: string;
  BOT_TIMEZONE: string;
  DELIVERY_TIME: string;
  PRICE_THRESHOLD_VND: string;
}

export interface Config {
  chatId: string;
  threadId: number;
  timezone: string;
  deliveryHour: number;
  deliveryMinute: number;
  priceThreshold: number;
  sheetCsvUrl: string;
}

export interface Dish {
  dishId: string;
  dishName: string;
  location: string;
  price: string;
  priceMaxVnd: number;
  tier: Tier;
  active: boolean;
}

export interface TelegramUser {
  id: string;
  name: string;
}

export interface TelegramMessage {
  message_id: number;
  message_thread_id?: number;
  chat: { id: number | string };
  from?: { id: number | string; username?: string; first_name?: string; last_name?: string };
  text?: string;
}

export interface TelegramCallback {
  id: string;
  from: { id: number | string; username?: string; first_name?: string; last_name?: string };
  message?: TelegramMessage;
  data?: string;
  __updateId?: number;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallback;
}

export interface SessionRow {
  session_id: string;
  user_id: string;
  user_name: string;
  source: "COMMAND" | "BROADCAST";
  state: "PRICE_MENU" | "RENDER_PENDING" | "OFFERED" | "ACCEPTED" | "SUPERSEDED";
  tier: Tier | null;
  chat_id: string;
  thread_id: number;
  message_id: number | null;
  current_offer_id: string | null;
  previous_accepted_offer_id: string | null;
  created_at: number;
  updated_at: number;
}

export interface OfferRow {
  offer_id: string;
  session_id: string;
  user_id: string;
  week_start: string;
  tier: Tier;
  dish_id: string;
  dish_name: string;
  location: string;
  price: string;
  price_max_vnd: number;
  status: "OFFERED" | "ACCEPTED" | "REPLACED";
  offered_at: number;
  confirmed_at: number | null;
}

export type CallbackAction = "tier" | "confirm" | "another" | "switch" | "retry" | "reset";

export interface ParsedCallback {
  action: CallbackAction;
  entityId: string;
  owner: string;
  tier?: Tier;
}
