import { parseDishesCsv } from "./csv";
import { getConfig, shortId } from "./time";
import { getSyncState, markSyncAttempt, markSyncFailure, storeSnapshot } from "./db";
import type { Env } from "./types";

export interface SyncResult {
  status: "SKIPPED" | "SYNCED" | "FAILED";
  snapshotId?: string;
  error?: string;
}

export async function syncMenu(env: Env, options: { maxAgeMs: number; force?: boolean }): Promise<SyncResult> {
  const config = getConfig(env);
  const state = await getSyncState(env);
  const now = Date.now();
  if (!options.force && state.last_success_at && now - state.last_success_at < options.maxAgeMs) {
    return { status: "SKIPPED", snapshotId: state.current_snapshot_id ?? undefined };
  }
  await markSyncAttempt(env, now);
  try {
    const response = await fetchWithTimeout(config.sheetCsvUrl, 7_000);
    if (!response.ok) throw new Error(`Sheet returned HTTP ${response.status}`);
    const raw = await response.text();
    const dishes = parseDishesCsv(raw, config.priceThreshold);
    const snapshotId = await storeSnapshot(env, dishes, lightweightHash(raw), now);
    console.log(JSON.stringify({ event: "menu_sync", status: "ok", snapshotId, rows: dishes.length }));
    return { status: "SYNCED", snapshotId };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await markSyncFailure(env, message);
    console.error(JSON.stringify({ event: "menu_sync", status: "failed", error: message, attempt: shortId() }));
    return { status: "FAILED", error: message, snapshotId: state.current_snapshot_id ?? undefined };
  }
}

function lightweightHash(value: string): string {
  let hash = 2166136261;
  for (const char of value) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { headers: { accept: "text/csv" }, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}
