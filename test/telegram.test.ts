import { describe, expect, it } from "vitest";
import { callbackData, parseCallback, priceKeyboard } from "../src/telegram";

describe("Telegram callback payloads", () => {
  it("round-trips compact tier callbacks", () => {
    const encoded = callbackData("tier", "session123", "123456", "CHEAP");
    expect(encoded.length).toBeLessThanOrEqual(64);
    expect(parseCallback(encoded)).toEqual({ action: "tier", entityId: "session123", owner: "123456", tier: "CHEAP" });
  });

  it("round-trips reset callbacks", () => {
    const encoded = callbackData("reset", "session123", "123456");
    expect(encoded.length).toBeLessThanOrEqual(64);
    expect(parseCallback(encoded)).toEqual({ action: "reset", entityId: "session123", owner: "123456" });
  });

  it("includes reset in the personal price menu", () => {
    const buttons = priceKeyboard("session123", "123456").inline_keyboard.flat();
    expect(buttons).toContainEqual({ text: "♻️ Reset món đã chọn tuần này", callback_data: "x|session123|123456" });
  });

  it("rejects malformed payloads", () => {
    expect(parseCallback("bad|payload")).toBeNull();
  });
});
