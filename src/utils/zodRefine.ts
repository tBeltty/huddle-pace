import type { z } from "zod";

/**
 * Zod 3 ran object-level refinements after "soft" check failures (too short,
 * not an integer, bad URL) and skipped them only when a value had the wrong
 * type. Zod 4 skips them after any failure. This predicate restores the Zod 3
 * behaviour so a form reports, for example, a decimal percentage and a total
 * that does not reach 100% in the same submit.
 */
export function unlessWrongType(payload: z.core.ParsePayload): boolean {
  return payload.issues.every((issue) => {
    if (issue.code === "invalid_type") return issue.expected === "int";
    return issue.code !== "invalid_value" && issue.code !== "invalid_union";
  });
}
