import { z } from "zod";

// Koios documents a list but also returns a single object with a JSON-encoded
// asset list. Reject ambiguous returns and let safeParse handle invalid JSON.
export function collateralOutput<T>(output: z.ZodType<T>) {
  return z.preprocess((raw) => {
    const value: unknown =
      Array.isArray(raw) && raw.length <= 1 ? (raw[0] ?? null) : raw;
    if (!value || typeof value !== "object" || !("asset_list" in value))
      return value;
    if (typeof value.asset_list !== "string") return value;
    try {
      return { ...value, asset_list: JSON.parse(value.asset_list) as unknown };
    } catch {
      return value;
    }
  }, output.nullable());
}
