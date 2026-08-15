import { prepareCallback, processMessage, runScheduled } from "./bot";
import { getConfig } from "./time";
import type { Env, TelegramUpdate } from "./types";

const WEBHOOK_PATH = "/telegram/webhook";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== WEBHOOK_PATH || request.method !== "POST") return new Response("Not found", { status: 404 });
    if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.TELEGRAM_WEBHOOK_SECRET) {
      return new Response("Unauthorized", { status: 401 });
    }
    let update: TelegramUpdate;
    try {
      update = await request.json() as TelegramUpdate;
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }
    console.log(JSON.stringify({
      event: "telegram_webhook_received",
      updateId: update.update_id,
      kind: update.message ? "message" : update.callback_query ? "callback_query" : "other",
      chatId: update.message?.chat.id ?? update.callback_query?.message?.chat.id ?? null,
      threadId: update.message?.message_thread_id ?? update.callback_query?.message?.message_thread_id ?? null
    }));
    const config = getConfig(env);
    if (update.callback_query) {
      update.callback_query.__updateId = update.update_id;
      const prepared = await prepareCallback(env, update.callback_query, config);
      if (prepared.run) ctx.waitUntil(prepared.run());
      return new Response("OK");
    }
    if (update.message) ctx.waitUntil(processMessage(env, update, config));
    return new Response("OK");
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runScheduled(env, getConfig(env)));
  }
};
