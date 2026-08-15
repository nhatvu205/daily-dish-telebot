import { describe, expect, it } from "vitest";
import { isDeliveryDue, mondayOf, stableOffset } from "../src/time";

describe("time and round-robin utilities", () => {
  it("finds the local Monday boundary", () => {
    expect(mondayOf("2026-08-16")).toBe("2026-08-10");
    expect(mondayOf("2026-08-17")).toBe("2026-08-17");
  });

  it("uses a stable but user-specific offset", () => {
    const first = stableOffset("100", "CHEAP", "2026-08-10", 8);
    expect(stableOffset("100", "CHEAP", "2026-08-10", 8)).toBe(first);
    expect(stableOffset("100", "EXPENSIVE", "2026-08-10", 8)).not.toBe(first);
  });

  it("only dispatches after the configured local weekday time", () => {
    const config = { deliveryHour: 17, deliveryMinute: 0 } as Parameters<typeof isDeliveryDue>[1];
    expect(isDeliveryDue({ date: "2026-08-17", weekday: "MON", hour: 16, minute: 59 }, config)).toBe(false);
    expect(isDeliveryDue({ date: "2026-08-17", weekday: "MON", hour: 17, minute: 0 }, config)).toBe(true);
    expect(isDeliveryDue({ date: "2026-08-16", weekday: "SUN", hour: 17, minute: 0 }, config)).toBe(false);
  });
});
