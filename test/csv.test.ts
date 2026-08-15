import { describe, expect, it } from "vitest";
import { parseDishesCsv, parsePriceMaxVnd } from "../src/csv";

describe("price parsing and menu validation", () => {
  it("extracts the maximum VND price from supported formats", () => {
    expect(parsePriceMaxVnd("44,000 - 55,000")).toBe(55_000);
    expect(parsePriceMaxVnd("50.000đ")).toBe(50_000);
    expect(parsePriceMaxVnd("35k - 40k")).toBe(40_000);
  });

  it("uses the explicit numeric column and applies the exact tier boundary", () => {
    const dishes = parseDishesCsv(
      "dish_id,dish_name,location,price,active,price_max_vnd\nA,Cheap,Near,\"49,999\",TRUE,49999\nB,Expensive,Far,50k,TRUE,50000\n",
      50_000
    );
    expect(dishes.map((dish) => [dish.dishId, dish.tier])).toEqual([
      ["A", "CHEAP"], ["B", "EXPENSIVE"]
    ]);
  });

  it("rejects duplicate active dish ids", () => {
    expect(() => parseDishesCsv(
      "dish_id,dish_name,location,price,active\nA,One,Here,40k,TRUE\nA,Two,There,50k,TRUE\n",
      50_000
    )).toThrow("Duplicate active dish_id");
  });
});
