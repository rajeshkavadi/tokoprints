import { z } from "zod";
import { ideaSchema } from "./ideas";
import type { Size } from "./mesh";

export const PRINT_BUCKET = "print-files";
export const STL_LIMIT = 25 * 1024 * 1024;
export const PHOTO_LIMIT = 5 * 1024 * 1024;
/** The printer's bed is 256 mm in each direction; keep a margin for the brim. */
export const MAX_PRINT_MM = 250;
export const MIN_PRINT_MM = 20;
/** Below this a face is only a few nozzle widths across and stops being recognisable. */
export const MIN_PERSON_MM = 80;
/** Height at which generated models are stored; print_scale converts to the chosen height. */
export const STORED_HEIGHT_MM = 100;

// Each generation costs real money, so both limits are enforced on the server.
export const MAX_ATTEMPTS_PER_REQUEST = 2;
export const DAILY_GENERATIONS_PER_CUSTOMER = 3;
export const DAILY_GENERATIONS_TOTAL = 15;

export const VIEWS = ["front", "back", "left", "right"] as const;
export type View = (typeof VIEWS)[number];
export const REQUIRED_VIEWS: readonly View[] = ["front", "back"];

export const UNITS = { mm: 1, cm: 10, inch: 25.4 } as const;
export type Unit = keyof typeof UNITS;

export const startSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("stl") }),
  z.object({
    kind: z.literal("photos"),
    subject: z.enum(["object", "person"]),
    views: z.array(z.enum(VIEWS)).max(4)
      .refine(views => new Set(views).size === views.length, "Add each side once")
      .refine(views => REQUIRED_VIEWS.every(view => views.includes(view)), "Add at least a front and a back photo"),
  }),
]);

export const submitSchema = ideaSchema.extend({
  scale: z.number().positive().finite(),
  // Read from the file by the customer's browser; ignored for generated models.
  size: z.tuple([z.number().nonnegative().finite(), z.number().nonnegative().finite(), z.number().nonnegative().finite()]),
  watertight: z.boolean().nullable(),
});

export const printedSize = (size: Size, scale: number) => size.map(value => value * scale) as Size;

/** Returns why this size cannot be made, or null when it can. */
export function sizeProblem(size: Size, scale: number, subject?: "object" | "person" | null): string | null {
  const printed = printedSize(size, scale), longest = Math.max(...printed);
  if (!Number.isFinite(longest) || longest <= 0) return "This model has no size";
  if (longest > MAX_PRINT_MM + 0.01) return `The longest side is ${Math.round(longest)} mm. The largest we can make is ${MAX_PRINT_MM} mm.`;
  if (longest < MIN_PRINT_MM - 0.01) return `The longest side is ${longest.toFixed(1)} mm. The smallest we can make is ${MIN_PRINT_MM} mm. Check the unit.`;
  if (subject === "person" && printed[2] < MIN_PERSON_MM - 0.01) return `Models of people need to be at least ${MIN_PERSON_MM} mm tall to keep the face recognisable.`;
  return null;
}

/** Checks an uploaded STL from its first bytes and stored length, without loading the whole file. */
export function looksLikeStl(head: Uint8Array, length: number) {
  if (length > STL_LIMIT || head.length < 84) return false;
  const count = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(80, true);
  const text = new TextDecoder("latin1").decode(head).toLowerCase();
  if (text.startsWith("solid") && text.includes("facet")) return true;
  return count > 0 && 84 + count * 50 <= length;
}
