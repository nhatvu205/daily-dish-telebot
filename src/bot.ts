import {
  acquireUserLease,
  allocateOffer,
  attachSessionMessage,
  broadcastExists,
  completeBroadcast,
  completeUpdate,
  claimUpdate,
  confirmOffer,
  createSession,
  getOffer,
  getOfferSession,
  getSession,
  latestAcceptedOffer,
  markOfferRendered,
  menuForTier,
  prepareSessionForTier,
  releaseUserLease,
  resetAcceptedOffersForWeek,
  returnToPriceMenu,
  claimBroadcast
} from "./db";
import { html, isDeliveryDue, localClock, mondayOf, shortId } from "./time";
import { callbackData, offerKeyboard, parseCallback, priceKeyboard, retryKeyboard, TelegramClient, telegramUser } from "./telegram";
import { syncMenu } from "./sync";
import type { Config, Env, OfferRow, ParsedCallback, SessionRow, TelegramCallback, TelegramMessage, TelegramUpdate, Tier } from "./types";

const HOURLY_SYNC_MS = 60 * 60 * 1000;
const COMMAND_SYNC_MS = 15 * 60 * 1000;

export function isConfiguredTopic(message: TelegramMessage, config: Config): boolean {
  return String(message.chat.id) === config.chatId && Number(message.message_thread_id ?? 0) === config.threadId;
}

export function isDishCommand(text: string | undefined): boolean {
  if (!text) return false;
  const firstToken = text.trim().split(/\s+/)[0]?.toLowerCase().split("@")[0];
  return firstToken === "/dish";
}

export async function processMessage(env: Env, update: TelegramUpdate, config: Config): Promise<void> {
  const message = update.message;
  const matchesTopic = Boolean(message && isConfiguredTopic(message, config));
  const matchesCommand = isDishCommand(message?.text);
  console.log(JSON.stringify({
    event: "telegram_message_evaluated",
    updateId: update.update_id,
    chatId: message?.chat.id ?? null,
    threadId: message?.message_thread_id ?? null,
    hasSender: Boolean(message?.from),
    command: message?.text?.trim().split(/\s+/)[0] ?? null,
    matchesTopic,
    matchesCommand
  }));
  if (!message || !message.from || !matchesTopic || !matchesCommand) return;
  const user = telegramUser(message.from);
  const token = shortId();
  if (!(await claimUpdate(env, update.update_id, user.id, token, Date.now()))) return;
  if (!(await acquireUserLease(env, user.id, token, Date.now()))) {
    await completeUpdate(env, update.update_id, "user busy");
    await new TelegramClient(env.TELEGRAM_BOT_TOKEN, config).sendMessage(`⏳ ${mention(user.id, user.name)}, bot đang xử lý yêu cầu khác. Vui lòng thử lại /dish.`);
    return;
  }
  try {
    const telegram = new TelegramClient(env.TELEGRAM_BOT_TOKEN, config);
    const accepted = await latestAcceptedOffer(env, user.id);
    if (accepted) {
      await telegram.sendMessage(`🔁 ${mention(user.id, user.name)} đang đổi từ <b>${html(accepted.dish_name)}</b>. Hãy chọn mức giá mới.`);
    }
    await sendPersonalPriceMenu(env, telegram, config, user, "COMMAND", accepted?.offer_id ?? null);
    await syncMenu(env, { maxAgeMs: COMMAND_SYNC_MS });
    await completeUpdate(env, update.update_id);
  } catch (error) {
    const messageText = errorMessage(error);
    await completeUpdate(env, update.update_id, messageText);
    console.error(JSON.stringify({ event: "dish_command", status: "failed", updateId: update.update_id, error: messageText }));
    try {
      await new TelegramClient(env.TELEGRAM_BOT_TOKEN, config).sendMessage(`⚠️ ${mention(user.id, user.name)}, chưa thể mở menu. Vui lòng thử lại /dish.`);
    } catch (telegramError) {
      console.error(JSON.stringify({ event: "dish_command_error_message", error: errorMessage(telegramError) }));
    }
  } finally {
    await releaseUserLease(env, user.id, token);
  }
}

export async function prepareCallback(env: Env, callback: TelegramCallback, config: Config): Promise<{ run?: () => Promise<void> }> {
  const telegram = new TelegramClient(env.TELEGRAM_BOT_TOKEN, config);
  const message = callback.message;
  const user = telegramUser(callback.from);
  const parsed = parseCallback(callback.data);
  if (!message || !isConfiguredTopic(message, config) || !parsed) {
    await safeAnswer(telegram, callback.id, "Phiên chọn món đã hết hạn. Dùng /dish để mở lại.");
    return {};
  }
  if (parsed.owner !== "G" && parsed.owner !== user.id) {
    await safeAnswer(telegram, callback.id, "Món này được gửi cho người khác. Dùng /dish để lấy món của bạn.");
    return {};
  }
  const token = shortId();
  const claimed = await claimUpdate(env, callbackUpdateId(callback), user.id, token, Date.now());
  if (!claimed) {
    await safeAnswer(telegram, callback.id, "Yêu cầu này đã được xử lý.");
    return {};
  }
  const leased = await acquireUserLease(env, user.id, token, Date.now());
  if (!leased) {
    await completeUpdate(env, callbackUpdateId(callback), "user busy");
    await safeAnswer(telegram, callback.id, "⏳ Bot đang xử lý yêu cầu trước đó.");
    return {};
  }
  await safeAnswer(telegram, callback.id, "⏳ Đang xử lý…");
  return {
    run: async () => {
      try {
        await processCallback(env, telegram, config, callback, user, parsed);
        await completeUpdate(env, callbackUpdateId(callback));
      } catch (error) {
        const messageText = errorMessage(error);
        await completeUpdate(env, callbackUpdateId(callback), messageText);
        console.error(JSON.stringify({ event: "callback", status: "failed", action: parsed.action, error: messageText }));
        await showCallbackFailure(env, telegram, parsed, user.id);
      } finally {
        await releaseUserLease(env, user.id, token);
      }
    }
  };
}

// The update id is attached by index.ts before this function is called. Keeping it on the callback avoids duplicating Telegram types.
function callbackUpdateId(callback: TelegramCallback): number {
  const value = callback.__updateId;
  if (!Number.isInteger(value)) throw new Error("Callback update id is missing");
  return value as number;
}

async function processCallback(
  env: Env,
  telegram: TelegramClient,
  config: Config,
  callback: TelegramCallback,
  user: { id: string; name: string },
  parsed: ParsedCallback
): Promise<void> {
  switch (parsed.action) {
    case "tier":
      await handleTier(env, telegram, config, callback, user, parsed);
      return;
    case "confirm":
      await handleConfirm(env, telegram, user.id, parsed.entityId);
      return;
    case "another":
      await handleAnother(env, telegram, config, user.id, parsed.entityId);
      return;
    case "switch":
      await handleSwitch(env, telegram, user.id, parsed.entityId);
      return;
    case "retry":
      await handleRetry(env, telegram, user.id, parsed.entityId);
      return;
    case "reset":
      await handleReset(env, telegram, config, user.id, parsed.entityId);
      return;
  }
}

async function handleTier(
  env: Env,
  telegram: TelegramClient,
  config: Config,
  callback: TelegramCallback,
  user: { id: string; name: string },
  parsed: ParsedCallback
): Promise<void> {
  if (!parsed.tier) throw new Error("Tier callback is missing tier");
  let session: SessionRow;
  if (parsed.owner === "G") {
    if (!(await broadcastExists(env, parsed.entityId))) {
      await telegram.sendMessage(`ℹ️ ${mention(user.id, user.name)}, menu chung này đã hết hạn. Dùng /dish để mở menu mới.`);
      return;
    }
    const accepted = await latestAcceptedOffer(env, user.id);
    session = await createSession(env, user, "BROADCAST", config, accepted?.offer_id ?? null);
    const placeholder = await telegram.sendMessage(loadingText(user.id, user.name, parsed.tier));
    await attachSessionMessage(env, session.session_id, placeholder.message_id);
  } else {
    const found = await getSession(env, parsed.entityId);
    if (!found || found.user_id !== user.id || !found.message_id) {
      await telegram.sendMessage(`ℹ️ ${mention(user.id, user.name)}, phiên chọn món đã hết hạn. Dùng /dish để mở lại.`);
      return;
    }
    session = found;
    await telegram.editMessageText(found.message_id, loadingText(user.id, user.name, parsed.tier));
  }
  const prepared = await prepareSessionForTier(env, session.session_id, parsed.tier);
  if (!prepared?.message_id) throw new Error("Could not prepare session");
  await allocateAndRender(env, telegram, prepared, config, false);
}

async function handleAnother(env: Env, telegram: TelegramClient, config: Config, userId: string, offerId: string): Promise<void> {
  const joined = await getOfferSession(env, offerId);
  if (!joined || joined.offer.user_id !== userId || joined.offer.status !== "OFFERED" ||
      joined.session.current_offer_id !== offerId || !joined.session.message_id) return;
  await telegram.editMessageText(joined.session.message_id, `⏳ ${mention(userId, joined.session.user_name)} đang chọn món khác…`);
  const prepared = await prepareSessionForTier(env, joined.session.session_id, joined.offer.tier);
  if (!prepared) throw new Error("Could not prepare replacement offer");
  const result = await allocateAndRender(env, telegram, prepared, config, true);
  if (result === "ONLY_CHOICE") {
    await telegram.editMessageText(joined.session.message_id, formatOffer(joined.offer, joined.session.user_id, joined.session.user_name), offerKeyboard(joined.offer.offer_id, joined.session.user_id));
    await markOfferRendered(env, joined.session.session_id);
  }
}

async function handleSwitch(env: Env, telegram: TelegramClient, userId: string, entityId: string): Promise<void> {
  const byOffer = await getOfferSession(env, entityId);
  const session = byOffer?.session ?? await getSession(env, entityId);
  if (!session || session.user_id !== userId || !session.message_id || (byOffer && session.current_offer_id !== entityId)) return;
  const reset = await returnToPriceMenu(env, session.session_id);
  if (!reset?.message_id) return;
  await telegram.editMessageText(reset.message_id, priceMenuText(userId, reset.user_name), priceKeyboard(reset.session_id, userId));
}

async function handleReset(env: Env, telegram: TelegramClient, config: Config, userId: string, sessionId: string): Promise<void> {
  const session = await getSession(env, sessionId);
  if (!session || session.user_id !== userId || session.state === "SUPERSEDED" || !session.message_id) return;
  const clock = localClock(Date.now(), config.timezone);
  const resetCount = await resetAcceptedOffersForWeek(env, userId, mondayOf(clock.date));
  await telegram.editMessageText(
    session.message_id,
    resetCount > 0
      ? `♻️ ${mention(userId, session.user_name)} đã reset ${resetCount} món đã chọn trong tuần này.\n\nChọn mức giá để chọn lại.`
      : `ℹ️ ${mention(userId, session.user_name)} chưa có món nào đã chọn trong tuần này.\n\nChọn mức giá để chọn món.`,
    priceKeyboard(session.session_id, userId)
  );
}

async function handleRetry(env: Env, telegram: TelegramClient, userId: string, sessionId: string): Promise<void> {
  const session = await getSession(env, sessionId);
  if (!session || session.user_id !== userId || !session.message_id) return;
  if (!session.current_offer_id) {
    await telegram.editMessageText(session.message_id, priceMenuText(userId, session.user_name), priceKeyboard(session.session_id, userId));
    return;
  }
  const offer = await getOffer(env, session.current_offer_id);
  if (!offer) throw new Error("Retry offer no longer exists");
  await renderOffer(env, telegram, session, offer);
}

async function handleConfirm(env: Env, telegram: TelegramClient, userId: string, offerId: string): Promise<void> {
  const joined = await getOfferSession(env, offerId);
  if (!joined || joined.offer.user_id !== userId || joined.offer.status !== "OFFERED" || joined.session.current_offer_id !== offerId) return;
  await confirmOffer(env, joined.offer);
  if (joined.session.message_id) {
    await telegram.clearKeyboard(joined.session.message_id);
  }
  await telegram.sendMessage(`✅ ${mention(userId, joined.session.user_name)} đã chọn <b>${html(joined.offer.dish_name)}</b>.`);
}

async function allocateAndRender(
  env: Env,
  telegram: TelegramClient,
  session: SessionRow,
  config: Config,
  another: boolean
): Promise<"RENDERED" | "ONLY_CHOICE" | "EMPTY"> {
  let dishes = await menuForTier(env, session.tier as Tier);
  if (dishes.length === 0) {
    await syncMenu(env, { maxAgeMs: 0, force: true });
    dishes = await menuForTier(env, session.tier as Tier);
  }
  if (dishes.length === 0) {
    if (session.message_id) await telegram.editMessageText(session.message_id,
      `ℹ️ ${mention(session.user_id, session.user_name)}, hiện chưa có món ở mức giá này.`, retryKeyboard(session.session_id, session.user_id));
    return "EMPTY";
  }
  const clock = localClock(Date.now(), config.timezone);
  const allocation = await allocateOffer(env, session, dishes, mondayOf(clock.date));
  if (!allocation) throw new Error("Could not allocate offer");
  if (another && allocation.onlyChoice) return "ONLY_CHOICE";
  const refreshedSession = await getSession(env, session.session_id);
  if (!refreshedSession) throw new Error("Session disappeared during allocation");
  await renderOffer(env, telegram, refreshedSession, allocation.offer);
  return "RENDERED";
}

async function renderOffer(env: Env, telegram: TelegramClient, session: SessionRow, offer: OfferRow): Promise<void> {
  if (!session.message_id) throw new Error("Session message is missing");
  await telegram.editMessageText(session.message_id, formatOffer(offer, session.user_id, session.user_name), offerKeyboard(offer.offer_id, session.user_id));
  await markOfferRendered(env, session.session_id);
}

async function showCallbackFailure(env: Env, telegram: TelegramClient, parsed: ParsedCallback, userId: string): Promise<void> {
  const sessionId = parsed.action === "retry" || parsed.action === "reset" || (parsed.action === "tier" && parsed.owner !== "G")
    ? parsed.entityId
    : (await getOfferSession(env, parsed.entityId))?.session.session_id;
  if (!sessionId) return;
  const session = await getSession(env, sessionId);
  if (!session || session.user_id !== userId || !session.message_id) return;
  try {
    await telegram.editMessageText(session.message_id,
      `⚠️ ${mention(userId, session.user_name)}, chưa thể hoàn tất thao tác.`, retryKeyboard(session.session_id, userId));
  } catch (error) {
    console.error(JSON.stringify({ event: "callback_failure_ui", error: errorMessage(error) }));
  }
}

async function sendPersonalPriceMenu(
  env: Env,
  telegram: TelegramClient,
  config: Config,
  user: { id: string; name: string },
  source: "COMMAND" | "BROADCAST",
  previousAcceptedOfferId: string | null
): Promise<void> {
  const session = await createSession(env, user, source, config, previousAcceptedOfferId);
  const message = await telegram.sendMessage(priceMenuText(user.id, user.name), priceKeyboard(session.session_id, user.id));
  await attachSessionMessage(env, session.session_id, message.message_id);
}

export async function runScheduled(env: Env, config: Config): Promise<void> {
  const clock = localClock(Date.now(), config.timezone);
  const due = isDeliveryDue(clock, config);
  if (!due) {
    await syncMenu(env, { maxAgeMs: HOURLY_SYNC_MS });
    return;
  }
  const claim = await claimBroadcast(env, clock.date, Date.now());
  if (!claim) return;
  const result = await syncMenu(env, { maxAgeMs: HOURLY_SYNC_MS, force: true });
  if (!result.snapshotId) {
    await completeBroadcast(env, clock.date, undefined, result.error ?? "No menu snapshot available");
    return;
  }
  const telegram = new TelegramClient(env.TELEGRAM_BOT_TOKEN, config);
  try {
    const message = await telegram.sendMessage(
      "🍽 <b>Chọn mức giá món hôm nay</b>\n\nAi cũng có thể bấm để nhận gợi ý riêng.",
      {
        inline_keyboard: [[
          { text: "💚 Rẻ (< 50.000đ)", callback_data: callbackData("tier", claim.broadcastId, "G", "CHEAP") },
          { text: "💸 Mắc (≥ 50.000đ)", callback_data: callbackData("tier", claim.broadcastId, "G", "EXPENSIVE") }
        ]]
      }
    );
    await completeBroadcast(env, clock.date, message.message_id);
  } catch (error) {
    const message = errorMessage(error);
    await completeBroadcast(env, clock.date, undefined, message);
    console.error(JSON.stringify({ event: "broadcast", status: "failed", date: clock.date, error: message }));
  }
}

function priceMenuText(userId: string, name: string): string {
  return `👤 Dành cho: ${mention(userId, name)}\n\n🍽 <b>Chọn mức giá</b>`;
}

function loadingText(userId: string, name: string, tier: Tier): string {
  return `⏳ ${mention(userId, name)} đang chọn món ${tier === "CHEAP" ? "rẻ" : "mắc"}…`;
}

function formatOffer(offer: OfferRow, userId: string, userName: string): string {
  return [
    `👤 Dành cho: ${mention(userId, userName)}`,
    "",
    `🍽 <b>${html(offer.dish_name)}</b>`,
    `📍 ${html(offer.location)}`,
    `💰 ${html(offer.price)}`
  ].join("\n");
}

function mention(userId: string, name: string): string {
  return `<a href="tg://user?id=${encodeURIComponent(userId)}">${html(name || userId)}</a>`;
}

async function safeAnswer(telegram: TelegramClient, callbackId: string, text: string): Promise<void> {
  try {
    await telegram.answerCallback(callbackId, text);
  } catch (error) {
    console.warn(JSON.stringify({ event: "callback_ack", status: "failed", error: errorMessage(error) }));
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
