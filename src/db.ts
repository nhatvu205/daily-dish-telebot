import { shortId, stableOffset } from "./time";
import type { Config, Dish, Env, OfferRow, SessionRow, TelegramUser, Tier } from "./types";

export interface SyncState {
  current_snapshot_id: string | null;
  last_attempt_at: number | null;
  last_success_at: number | null;
  last_error: string | null;
}

export async function getSyncState(env: Env): Promise<SyncState> {
  return (await env.DB.prepare("SELECT current_snapshot_id, last_attempt_at, last_success_at, last_error FROM sync_state WHERE singleton = 1").first<SyncState>())
    ?? { current_snapshot_id: null, last_attempt_at: null, last_success_at: null, last_error: null };
}

export async function markSyncAttempt(env: Env, now: number): Promise<void> {
  await env.DB.prepare("UPDATE sync_state SET last_attempt_at = ? WHERE singleton = 1").bind(now).run();
}

export async function markSyncFailure(env: Env, message: string): Promise<void> {
  await env.DB.prepare("UPDATE sync_state SET last_error = ? WHERE singleton = 1").bind(message.slice(0, 500)).run();
}

export async function storeSnapshot(env: Env, dishes: Dish[], sourceHash: string, now: number): Promise<string> {
  const snapshotId = shortId();
  await env.DB.prepare(
    "INSERT INTO menu_snapshots (snapshot_id, source_hash, row_count, status, created_at) VALUES (?, ?, ?, 'LOADING', ?)"
  ).bind(snapshotId, sourceHash, dishes.length, now).run();
  for (let index = 0; index < dishes.length; index += 80) {
    const statements = dishes.slice(index, index + 80).map((dish) => env.DB.prepare(
      "INSERT INTO dishes (snapshot_id, dish_id, dish_name, location, price, price_max_vnd, tier, active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)"
    ).bind(snapshotId, dish.dishId, dish.dishName, dish.location, dish.price, dish.priceMaxVnd, dish.tier));
    await env.DB.batch(statements);
  }
  await env.DB.batch([
    env.DB.prepare("UPDATE menu_snapshots SET status = 'READY' WHERE snapshot_id = ?").bind(snapshotId),
    env.DB.prepare("UPDATE sync_state SET current_snapshot_id = ?, last_success_at = ?, last_error = NULL WHERE singleton = 1").bind(snapshotId, now)
  ]);
  return snapshotId;
}

export async function menuForTier(env: Env, tier: Tier): Promise<Dish[]> {
  const rows = await env.DB.prepare(
    "SELECT d.dish_id, d.dish_name, d.location, d.price, d.price_max_vnd, d.tier, d.active " +
      "FROM dishes d JOIN sync_state s ON s.current_snapshot_id = d.snapshot_id " +
      "WHERE d.active = 1 AND d.tier = ? ORDER BY d.dish_id"
  ).bind(tier).all<{
    dish_id: string; dish_name: string; location: string; price: string; price_max_vnd: number; tier: Tier; active: number;
  }>();
  return (rows.results ?? []).map((row) => ({
    dishId: row.dish_id, dishName: row.dish_name, location: row.location, price: row.price,
    priceMaxVnd: row.price_max_vnd, tier: row.tier, active: Boolean(row.active)
  }));
}

export async function claimUpdate(env: Env, updateId: number, userId: string, token: string, now: number): Promise<boolean> {
  const result = await env.DB.prepare(
    "INSERT INTO telegram_updates (update_id, user_id, claim_token, status, lease_until, received_at) VALUES (?, ?, ?, 'PROCESSING', ?, ?) " +
      "ON CONFLICT(update_id) DO UPDATE SET user_id = excluded.user_id, claim_token = excluded.claim_token, status = 'PROCESSING', lease_until = excluded.lease_until, error = NULL " +
      "WHERE telegram_updates.status = 'FAILED' OR telegram_updates.lease_until < ?"
  ).bind(updateId, userId, token, now + 30_000, now, now).run();
  return result.meta.changes === 1;
}

export async function completeUpdate(env: Env, updateId: number, error?: string): Promise<void> {
  const now = Date.now();
  await env.DB.prepare(
    "UPDATE telegram_updates SET status = ?, completed_at = ?, error = ? WHERE update_id = ?"
  ).bind(error ? "FAILED" : "DONE", now, error?.slice(0, 500) ?? null, updateId).run();
}

export async function acquireUserLease(env: Env, userId: string, token: string, now: number): Promise<boolean> {
  const result = await env.DB.prepare(
    "INSERT INTO user_leases (user_id, lease_token, lease_until, updated_at) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(user_id) DO UPDATE SET lease_token = excluded.lease_token, lease_until = excluded.lease_until, updated_at = excluded.updated_at " +
      "WHERE user_leases.lease_until < ?"
  ).bind(userId, token, now + 30_000, now, now).run();
  return result.meta.changes === 1;
}

export async function releaseUserLease(env: Env, userId: string, token: string): Promise<void> {
  await env.DB.prepare("DELETE FROM user_leases WHERE user_id = ? AND lease_token = ?").bind(userId, token).run();
}

export async function latestAcceptedOffer(env: Env, userId: string): Promise<OfferRow | null> {
  return await env.DB.prepare(
    "SELECT * FROM offers WHERE user_id = ? AND status = 'ACCEPTED' ORDER BY confirmed_at DESC LIMIT 1"
  ).bind(userId).first<OfferRow>();
}

export async function createSession(env: Env, user: TelegramUser, source: "COMMAND" | "BROADCAST", config: Config, previousOfferId: string | null): Promise<SessionRow> {
  const now = Date.now();
  const session: SessionRow = {
    session_id: shortId(), user_id: user.id, user_name: user.name, source, state: "PRICE_MENU", tier: null,
    chat_id: config.chatId, thread_id: config.threadId, message_id: null, current_offer_id: null,
    previous_accepted_offer_id: previousOfferId, created_at: now, updated_at: now
  };
  await env.DB.prepare(
    "INSERT INTO sessions (session_id, user_id, user_name, source, state, tier, chat_id, thread_id, message_id, current_offer_id, previous_accepted_offer_id, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL, ?, ?, ?)"
  ).bind(session.session_id, session.user_id, session.user_name, session.source, session.state, session.chat_id, session.thread_id,
    session.previous_accepted_offer_id, session.created_at, session.updated_at).run();
  return session;
}

export async function attachSessionMessage(env: Env, sessionId: string, messageId: number): Promise<void> {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("UPDATE sessions SET message_id = ?, updated_at = ? WHERE session_id = ?").bind(messageId, now, sessionId),
    env.DB.prepare("UPDATE sessions SET state = 'SUPERSEDED', updated_at = ? WHERE user_id = (SELECT user_id FROM sessions WHERE session_id = ?) AND session_id <> ? AND state IN ('PRICE_MENU', 'RENDER_PENDING', 'OFFERED')")
      .bind(now, sessionId, sessionId)
  ]);
}

export async function getSession(env: Env, sessionId: string): Promise<SessionRow | null> {
  return await env.DB.prepare("SELECT * FROM sessions WHERE session_id = ?").bind(sessionId).first<SessionRow>();
}

export async function getOffer(env: Env, offerId: string): Promise<OfferRow | null> {
  return await env.DB.prepare("SELECT * FROM offers WHERE offer_id = ?").bind(offerId).first<OfferRow>();
}

export async function prepareSessionForTier(env: Env, sessionId: string, tier: Tier): Promise<SessionRow | null> {
  const now = Date.now();
  await env.DB.prepare(
    "UPDATE sessions SET tier = ?, state = 'RENDER_PENDING', updated_at = ? WHERE session_id = ? AND state IN ('PRICE_MENU', 'OFFERED', 'ACCEPTED')"
  ).bind(tier, now, sessionId).run();
  return getSession(env, sessionId);
}

export async function allocateOffer(env: Env, session: SessionRow, dishes: Dish[], weekStart: string): Promise<{ offer: OfferRow; onlyChoice: boolean } | null> {
  if (!session.tier || dishes.length === 0) return null;
  const cursor = await env.DB.prepare(
    "SELECT last_dish_id, turns FROM rotation_cursors WHERE user_id = ? AND tier = ? AND week_start = ?"
  ).bind(session.user_id, session.tier, weekStart).first<{ last_dish_id: string; turns: number }>();
  const currentOffer = session.current_offer_id ? await getOffer(env, session.current_offer_id) : null;
  if (currentOffer && currentOffer.status === "OFFERED" && dishes.length === 1) return { offer: currentOffer, onlyChoice: true };

  let index: number;
  if (!cursor) {
    index = stableOffset(session.user_id, session.tier, weekStart, dishes.length);
  } else {
    const afterCursor = dishes.findIndex((dish) => dish.dishId > cursor.last_dish_id);
    index = afterCursor >= 0 ? afterCursor : 0;
  }
  const dish = dishes[index];
  if (!dish) throw new Error("Could not allocate dish");
  const now = Date.now();
  const offer: OfferRow = {
    offer_id: shortId(), session_id: session.session_id, user_id: session.user_id, week_start: weekStart, tier: session.tier,
    dish_id: dish.dishId, dish_name: dish.dishName, location: dish.location, price: dish.price, price_max_vnd: dish.priceMaxVnd,
    status: "OFFERED", offered_at: now, confirmed_at: null
  };
  const turns = (cursor?.turns ?? 0) + 1;
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO rotation_cursors (user_id, tier, week_start, last_dish_id, turns, updated_at) VALUES (?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(user_id, tier, week_start) DO UPDATE SET last_dish_id = excluded.last_dish_id, turns = excluded.turns, updated_at = excluded.updated_at"
    ).bind(session.user_id, session.tier, weekStart, dish.dishId, turns, now),
    env.DB.prepare(
      "INSERT INTO offers (offer_id, session_id, user_id, week_start, tier, dish_id, dish_name, location, price, price_max_vnd, status, offered_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OFFERED', ?)"
    ).bind(offer.offer_id, offer.session_id, offer.user_id, offer.week_start, offer.tier, offer.dish_id, offer.dish_name,
      offer.location, offer.price, offer.price_max_vnd, offer.offered_at),
    env.DB.prepare("UPDATE sessions SET current_offer_id = ?, state = 'RENDER_PENDING', updated_at = ? WHERE session_id = ?")
      .bind(offer.offer_id, now, session.session_id)
  ]);
  return { offer, onlyChoice: false };
}

export async function markOfferRendered(env: Env, sessionId: string): Promise<void> {
  await env.DB.prepare("UPDATE sessions SET state = 'OFFERED', updated_at = ? WHERE session_id = ?").bind(Date.now(), sessionId).run();
}

export async function returnToPriceMenu(env: Env, sessionId: string): Promise<SessionRow | null> {
  await env.DB.prepare(
    "UPDATE sessions SET state = 'PRICE_MENU', tier = NULL, current_offer_id = NULL, updated_at = ? WHERE session_id = ? AND state <> 'SUPERSEDED'"
  ).bind(Date.now(), sessionId).run();
  return getSession(env, sessionId);
}

export async function resetAcceptedOffersForWeek(env: Env, userId: string, weekStart: string): Promise<number> {
  const result = await env.DB.prepare(
    "UPDATE offers SET status = 'REPLACED' WHERE user_id = ? AND week_start = ? AND status = 'ACCEPTED'"
  ).bind(userId, weekStart).run();
  return result.meta.changes;
}

export async function confirmOffer(env: Env, offer: OfferRow): Promise<void> {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("UPDATE offers SET status = 'REPLACED' WHERE user_id = ? AND status = 'ACCEPTED' AND offer_id <> ?")
      .bind(offer.user_id, offer.offer_id),
    env.DB.prepare("UPDATE offers SET status = 'ACCEPTED', confirmed_at = ? WHERE offer_id = ? AND status = 'OFFERED'")
      .bind(now, offer.offer_id),
    env.DB.prepare("UPDATE sessions SET state = 'ACCEPTED', updated_at = ? WHERE session_id = ?")
      .bind(now, offer.session_id)
  ]);
}

export async function getOfferSession(env: Env, offerId: string): Promise<{ offer: OfferRow; session: SessionRow } | null> {
  const row = await env.DB.prepare(
    "SELECT o.offer_id AS o_offer_id, o.session_id AS o_session_id, o.user_id AS o_user_id, o.week_start AS o_week_start, o.tier AS o_tier, " +
      "o.dish_id AS o_dish_id, o.dish_name AS o_dish_name, o.location AS o_location, o.price AS o_price, o.price_max_vnd AS o_price_max_vnd, " +
      "o.status AS o_status, o.offered_at AS o_offered_at, o.confirmed_at AS o_confirmed_at, " +
      "s.session_id, s.user_id, s.user_name, s.source, s.state, s.tier, s.chat_id, s.thread_id, s.message_id, s.current_offer_id, s.previous_accepted_offer_id, s.created_at, s.updated_at " +
      "FROM offers o JOIN sessions s ON s.session_id = o.session_id WHERE o.offer_id = ?"
  ).bind(offerId).first<Record<string, unknown>>();
  if (!row) return null;
  const offer: OfferRow = {
    offer_id: String(row.o_offer_id), session_id: String(row.o_session_id), user_id: String(row.o_user_id), week_start: String(row.o_week_start),
    tier: row.o_tier as Tier, dish_id: String(row.o_dish_id), dish_name: String(row.o_dish_name), location: String(row.o_location),
    price: String(row.o_price), price_max_vnd: Number(row.o_price_max_vnd), status: row.o_status as OfferRow["status"],
    offered_at: Number(row.o_offered_at), confirmed_at: row.o_confirmed_at == null ? null : Number(row.o_confirmed_at)
  };
  const session: SessionRow = {
    session_id: String(row.session_id), user_id: String(row.user_id), user_name: String(row.user_name), source: row.source as SessionRow["source"],
    state: row.state as SessionRow["state"], tier: row.tier as Tier | null, chat_id: String(row.chat_id), thread_id: Number(row.thread_id),
    message_id: row.message_id == null ? null : Number(row.message_id), current_offer_id: row.current_offer_id == null ? null : String(row.current_offer_id),
    previous_accepted_offer_id: row.previous_accepted_offer_id == null ? null : String(row.previous_accepted_offer_id),
    created_at: Number(row.created_at), updated_at: Number(row.updated_at)
  };
  return { offer, session };
}

export async function claimBroadcast(env: Env, localDate: string, now: number): Promise<{ broadcastId: string } | null> {
  const existing = await env.DB.prepare("SELECT broadcast_id, status, lease_until FROM daily_broadcasts WHERE local_date = ?").bind(localDate)
    .first<{ broadcast_id: string; status: string; lease_until: number }>();
  const token = shortId();
  if (!existing) {
    const broadcastId = shortId();
    const result = await env.DB.prepare(
      "INSERT INTO daily_broadcasts (local_date, broadcast_id, status, lease_token, lease_until, created_at) VALUES (?, ?, 'PROCESSING', ?, ?, ?)"
    ).bind(localDate, broadcastId, token, now + 30_000, now).run();
    return result.meta.changes === 1 ? { broadcastId } : null;
  }
  if (existing.status === "SENT" || existing.lease_until >= now) return null;
  const result = await env.DB.prepare(
    "UPDATE daily_broadcasts SET status = 'PROCESSING', lease_token = ?, lease_until = ?, last_error = NULL WHERE local_date = ? AND status <> 'SENT' AND lease_until < ?"
  ).bind(token, now + 30_000, localDate, now).run();
  return result.meta.changes === 1 ? { broadcastId: existing.broadcast_id } : null;
}

export async function completeBroadcast(env: Env, localDate: string, messageId?: number, error?: string): Promise<void> {
  await env.DB.prepare(
    "UPDATE daily_broadcasts SET status = ?, message_id = ?, sent_at = ?, lease_until = 0, last_error = ? WHERE local_date = ?"
  ).bind(error ? "FAILED" : "SENT", messageId ?? null, error ? null : Date.now(), error?.slice(0, 500) ?? null, localDate).run();
}

export async function broadcastExists(env: Env, broadcastId: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT 1 AS found FROM daily_broadcasts WHERE broadcast_id = ? AND status = 'SENT'").bind(broadcastId)
    .first<{ found: number }>();
  return Boolean(row?.found);
}
