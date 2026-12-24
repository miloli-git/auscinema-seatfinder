import { describe, expect, it } from "vitest";
import css from "./styles.css?raw";

const token = (name: string): string => {
  const hex = new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i").exec(css)?.[1];
  if (!hex) throw new Error(`no hex value for --${name}`);
  return hex;
};

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(token(a)), luminance(token(b))].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe("seat ramp", () => {
  it("gets brighter with every step", () => {
    const steps = ["q-weak", "q-ok", "q-good", "q-great", "q-elite"].map((q) => contrast(q, "pit"));
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
  });

  it("keeps the weakest bookable seat apart from the dark room and from sold seats", () => {
    expect(contrast("q-weak", "pit")).toBeGreaterThanOrEqual(2.68);
    expect(contrast("q-weak", "q-sold")).toBeGreaterThanOrEqual(2.13);
  });
});

describe("text on colour", () => {
  it.each(["event", "hoyts", "reading", "village"])("white text is readable on the %s header", (chain) => {
    expect(contrast(`chain-${chain}`, "on-dark")).toBeGreaterThanOrEqual(4.5);
  });

  it.each(["crimson", "navy", "purple", "teal", "orange", "pink", "magenta"])(
    "white text is readable on a %s caption",
    (block) => {
      expect(contrast(`block-${block}`, "on-dark")).toBeGreaterThanOrEqual(4.5);
    },
  );

  it("black text is readable on a mustard caption", () => {
    expect(contrast("block-mustard", "ink")).toBeGreaterThanOrEqual(4.5);
  });
});
