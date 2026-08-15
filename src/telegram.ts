import type { Config, ParsedCallback, TelegramUser, Tier } from "./types";

interface TelegramResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  parameters?: { retry_after?: number };
}

export interface InlineKeyboard {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
}

export class TelegramError extends Error {
  constructor(readonly status: number, message: string, readonly retryAfterSeconds?: number) {
    super(message);
  }
}

export class TelegramClient {
  constructor(private readonly token: string, private readonly config: Config) {}

  async sendMessage(text: string, replyMarkup?: InlineKeyboard): Promise<{ message_id: number }> {
    return this.call("sendMessage", {
      chat_id: this.config.chatId,
      message_thread_id: this.config.threadId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: replyMarkup
    });
  }

  async editMessageText(messageId: number, text: string, replyMarkup?: InlineKeyboard): Promise<unknown> {
    return this.call("editMessageText", {
      chat_id: this.config.chatId,
      message_id: messageId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: replyMarkup
    });
  }

  async clearKeyboard(messageId: number): Promise<unknown> {
    return this.call("editMessageReplyMarkup", {
      chat_id: this.config.chatId,
      message_id: messageId,
      reply_markup: { inline_keyboard: [] }
    });
  }

  async answerCallback(callbackId: string, text: string): Promise<void> {
    await this.call("answerCallbackQuery", {
      callback_query_id: callbackId,
      text,
      show_alert: false
    }, 1);
  }

  private async call<T>(method: string, payload: Record<string, unknown>, attempts = 2): Promise<T> {
    let lastError: TelegramError | undefined;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const response = await fetchWithTimeout(`https://api.telegram.org/bot${this.token}/${method}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload)
        }, 6_000);
        const body = await response.json().catch(() => ({})) as TelegramResponse<T>;
        if (response.ok && body.ok) return body.result as T;
        const retryAfter = body.parameters?.retry_after;
        lastError = new TelegramError(response.status, `Telegram ${method} failed: ${body.description ?? response.statusText}`, retryAfter);
        if (attempt === attempts || (response.status !== 429 && response.status < 500)) break;
        await delay(Math.min((retryAfter ?? attempt) * 1000, 6_000));
      } catch (error) {
        lastError = new TelegramError(0, `Telegram ${method} request failed: ${error instanceof Error ? error.message : String(error)}`);
        if (attempt === attempts) break;
        await delay(attempt * 400);
      }
    }
    throw lastError ?? new TelegramError(0, `Telegram ${method} failed`);
  }
}

export function telegramUser(from: { id: number | string; username?: string; first_name?: string; last_name?: string }): TelegramUser {
  const fullName = [from.first_name, from.last_name].filter(Boolean).join(" ").trim();
  return { id: String(from.id), name: from.username ? `@${from.username}` : (fullName || String(from.id)) };
}

export function callbackData(action: "tier", entityId: string, owner: string, tier: Tier): string;
export function callbackData(action: Exclude<ParsedCallback["action"], "tier">, entityId: string, owner: string): string;
export function callbackData(action: ParsedCallback["action"], entityId: string, owner: string, tier?: Tier): string {
  const encoded = action === "tier"
    ? `t|${tier === "CHEAP" ? "C" : "E"}|${entityId}|${owner}`
    : `${({ confirm: "c", another: "n", switch: "s", retry: "r", reset: "x" } as const)[action]}|${entityId}|${owner}`;
  if (encoded.length > 64) throw new Error("Telegram callback_data is too long");
  return encoded;
}

export function parseCallback(data: string | undefined): ParsedCallback | null {
  const parts = (data ?? "").split("|");
  if (parts[0] === "t" && parts.length === 4 && (parts[1] === "C" || parts[1] === "E") && parts[2] && parts[3]) {
    return { action: "tier", tier: parts[1] === "C" ? "CHEAP" : "EXPENSIVE", entityId: parts[2], owner: parts[3] };
  }
  const actions: Record<string, Exclude<ParsedCallback["action"], "tier">> = {
    c: "confirm", n: "another", s: "switch", r: "retry", x: "reset"
  };
  const action = actions[parts[0] ?? ""];
  if (!action || parts.length !== 3 || !parts[1] || !parts[2]) return null;
  return { action, entityId: parts[1], owner: parts[2] };
}

export function priceKeyboard(entityId: string, owner: string): InlineKeyboard {
  return {
    inline_keyboard: [
      [
        { text: "💚 Rẻ (< 50.000đ)", callback_data: callbackData("tier", entityId, owner, "CHEAP") },
        { text: "💸 Mắc (≥ 50.000đ)", callback_data: callbackData("tier", entityId, owner, "EXPENSIVE") }
      ],
      [{ text: "♻️ Reset món đã chọn tuần này", callback_data: callbackData("reset", entityId, owner) }]
    ]
  };
}

export function offerKeyboard(offerId: string, owner: string): InlineKeyboard {
  return {
    inline_keyboard: [
      [
        { text: "✅ Ăn món này", callback_data: callbackData("confirm", offerId, owner) },
        { text: "🔄 Món khác", callback_data: callbackData("another", offerId, owner) }
      ],
      [{ text: "↔️ Đổi mức giá", callback_data: callbackData("switch", offerId, owner) }]
    ]
  };
}

export function retryKeyboard(sessionId: string, owner: string): InlineKeyboard {
  return {
    inline_keyboard: [[
      { text: "🔁 Thử lại", callback_data: callbackData("retry", sessionId, owner) },
      { text: "↔️ Đổi mức giá", callback_data: callbackData("switch", sessionId, owner) }
    ]]
  };
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function fetchWithTimeout(input: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}
