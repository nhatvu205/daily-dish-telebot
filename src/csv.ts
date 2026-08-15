import type { Dish, Tier } from "./types";

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  if (quoted) throw new Error("CSV has an unclosed quoted field");
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.replace(/\r$/, ""));
    rows.push(row);
  }
  return rows;
}

export function parsePriceMaxVnd(value: string): number | null {
  const matches = value.match(/\d[\d.,\s]*(?:[kK])?/g) ?? [];
  const values = matches.map((match) => {
    const compact = match.replace(/\s/g, "");
    const isK = /[kK]$/.test(compact);
    const digits = compact.replace(/[kK.,]/g, "");
    if (!/^\d+$/.test(digits)) return NaN;
    return Number(digits) * (isK ? 1000 : 1);
  }).filter((price) => Number.isSafeInteger(price) && price > 0);
  return values.length ? Math.max(...values) : null;
}

export function truthy(value: string): boolean {
  return ["true", "1", "yes", "y"].includes(value.trim().toLowerCase());
}

export function parseDishesCsv(text: string, threshold: number): Dish[] {
  const rows = parseCsv(text).filter((row) => row.some((cell) => cell.trim() !== ""));
  if (rows.length < 2) throw new Error("Sheet has no dish rows");
  const headers = rows[0]?.map((header) => header.trim().toLowerCase());
  if (!headers) throw new Error("Sheet header is missing");
  const required = ["dish_id", "dish_name", "location", "price", "active"];
  for (const field of required) if (!headers.includes(field)) throw new Error(`Sheet is missing ${field}`);
  const indexOf = (name: string) => headers.indexOf(name);
  const dishes: Dish[] = [];
  const seen = new Set<string>();
  for (const row of rows.slice(1)) {
    const get = (name: string) => row[indexOf(name)]?.trim() ?? "";
    const active = truthy(get("active"));
    if (!active) continue;
    const dishId = get("dish_id");
    const dishName = get("dish_name");
    const location = get("location");
    const price = get("price");
    const explicitMax = get("price_max_vnd");
    const priceMaxVnd = explicitMax ? parsePriceMaxVnd(explicitMax) : parsePriceMaxVnd(price);
    if (!dishId || !dishName || !location || !price || !priceMaxVnd) {
      throw new Error(`Active dish row is incomplete or has an invalid price (${dishId || "no dish_id"})`);
    }
    if (seen.has(dishId)) throw new Error(`Duplicate active dish_id: ${dishId}`);
    seen.add(dishId);
    const tier: Tier = priceMaxVnd < threshold ? "CHEAP" : "EXPENSIVE";
    dishes.push({ dishId, dishName, location, price, priceMaxVnd, tier, active: true });
  }
  if (dishes.length === 0) throw new Error("Sheet has no active valid dishes");
  return dishes.sort((left, right) => left.dishId.localeCompare(right.dishId));
}
