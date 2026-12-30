import { describe, expect, it } from "vitest";
import { writeStl } from "./mesh";
import { looksLikeStl, sizeProblem, startSchema, STL_LIMIT, UNITS } from "./print-requests";

describe("print sizes", () => {
  it("accepts a size that fits", () => expect(sizeProblem([100, 50, 100], 1.2)).toBeNull());
  it("rejects anything larger than the bed", () => expect(sizeProblem([100, 50, 100], 2.6)).toMatch(/largest/));
  it("catches a design in inches read as millimetres", () => {
    expect(sizeProblem([4, 2, 4], UNITS.mm)).toMatch(/Check the unit/);
    expect(sizeProblem([4, 2, 4], UNITS.inch)).toBeNull();
  });
  it("keeps people tall enough for a face", () => {
    expect(sizeProblem([50, 30, 100], 0.5, "person")).toMatch(/80 mm/);
    expect(sizeProblem([50, 30, 100], 0.5, "object")).toBeNull();
  });
  it("rejects an empty model", () => expect(sizeProblem([0, 0, 0], 1)).toMatch(/no size/));
});

describe("starting a request", () => {
  const photos = (views: string[]) => startSchema.safeParse({ kind: "photos", subject: "person", views }).success;
  it("needs front and back", () => { expect(photos(["front", "back"])).toBe(true); expect(photos(["front", "left", "right"])).toBe(false); });
  it("rejects repeated sides and unknown names", () => { expect(photos(["front", "back", "back"])).toBe(false); expect(photos(["front", "back", "../x"])).toBe(false); });
});

describe("stored STL check", () => {
  const file = writeStl(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
  it("accepts a real file", () => expect(looksLikeStl(file, file.length)).toBe(true));
  it("rejects other content, short files and oversized files", () => {
    expect(looksLikeStl(new Uint8Array(512).fill(60), 512)).toBe(false);
    expect(looksLikeStl(file, 100)).toBe(false);
    expect(looksLikeStl(file, STL_LIMIT + 1)).toBe(false);
  });
});
