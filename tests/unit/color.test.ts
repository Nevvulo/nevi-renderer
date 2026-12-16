import { describe, expect, test } from "bun:test";
import { contrastRatio, ensureContrast, parseColor, toHex } from "../../src/core/color";

describe("parseColor", () => {
  test("hex forms", () => {
    expect(parseColor("#fff")).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor("#9074f2")).toEqual({ r: 144, g: 116, b: 242, a: 1 });
    expect(parseColor("9074F2")).toEqual({ r: 144, g: 116, b: 242, a: 1 });
    expect(parseColor("#00000080")!.a).toBeCloseTo(128 / 255);
    expect(parseColor("#f008")!.a).toBeCloseTo(136 / 255);
  });

  test("rgb() and hsl()", () => {
    expect(parseColor("rgb(255, 0, 0)")).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(parseColor("rgba(0,0,0,0.5)")).toEqual({ r: 0, g: 0, b: 0, a: 0.5 });
    expect(parseColor("rgb(100% 0% 0% / 50%)")).toEqual({ r: 255, g: 0, b: 0, a: 0.5 });
    expect(parseColor("RGB(300, -5, 10)")).toEqual({ r: 255, g: 0, b: 10, a: 1 });
    expect(parseColor("hsl(120, 100%, 50%)")).toEqual({ r: 0, g: 255, b: 0, a: 1 });
    expect(parseColor("hsla(0, 0%, 100%, 0.25)")).toEqual({ r: 255, g: 255, b: 255, a: 0.25 });
  });

  test("names and Discord integers", () => {
    expect(parseColor("red")).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(parseColor(" Gold ")).toEqual({ r: 255, g: 215, b: 0, a: 1 });
    expect(parseColor(0x9074f2)).toEqual({ r: 144, g: 116, b: 242, a: 1 });
    expect(parseColor(0)).toEqual({ r: 0, g: 0, b: 0, a: 1 });
    expect(parseColor(0xffffff)).toEqual({ r: 255, g: 255, b: 255, a: 1 });
  });

  test("rejects anything that could smuggle CSS", () => {
    for (const bad of [
      "red; background:url(http://127.0.0.1/)",
      "#000), url(http://127.0.0.1/)",
      "#fff, url(x)",
      "rgb(1,2,3) url(x)",
      "rgb(1,2,3), red",
      "url(http://127.0.0.1/)",
      "var(--x)",
      "expression(alert(1))",
      "linear-gradient(red, blue)",
      "#ggg",
      "#12345",
      "rgb(1,2)",
      "rgb(1,2,3,4,5)",
      "transparent; x",
      "",
      "x".repeat(100),
      "constructor",
      "__proto__",
    ]) {
      expect(parseColor(bad)).toBeNull();
    }
  });

  test("rejects non-colour values", () => {
    for (const bad of [-1, 0x1000000, 1.5, NaN, Infinity, null, undefined, {}, [], true]) expect(parseColor(bad)).toBeNull();
  });

  test("toHex round-trips", () => {
    for (const hex of ["#000000", "#9074f2", "#ffffff", "#12345678"]) expect(toHex(parseColor(hex)!)).toBe(hex);
  });
});

describe("contrast", () => {
  const black = parseColor("#000")!;
  const white = parseColor("#fff")!;

  test("contrastRatio", () => {
    expect(contrastRatio(black, white)).toBeCloseTo(21, 5);
    expect(contrastRatio(white, black)).toBeCloseTo(21, 5);
    expect(contrastRatio(white, white)).toBeCloseTo(1, 5);
    expect(contrastRatio(parseColor("#767676")!, white)).toBeCloseTo(4.54, 1);
  });

  test("ensureContrast reaches 4.5:1 on dark card backgrounds", () => {
    const backgrounds = ["#0d0c14", "#1b1630", "#000000", "#2a2a2a"].map((c) => parseColor(c)!);
    const roles = ["#000000", "#000080", "#1f1f1f", "#7a0000", "#9074f2", "#2b2d31", "#3e1d5c", "#0000ff", "#00000000"].map((c) => parseColor(c)!);
    for (const bg of backgrounds) {
      for (const fg of roles) {
        const out = ensureContrast(fg, bg, 4.5);
        expect(contrastRatio(out, bg)).toBeGreaterThanOrEqual(4.5);
        expect(out.a).toBe(1);
      }
    }
  });

  test("leaves a colour that already contrasts unchanged", () => {
    const fg = parseColor("#cfc3ff")!;
    expect(ensureContrast(fg, parseColor("#0d0c14")!)).toEqual(fg);
  });

  test("falls back to white when nothing on the way is enough", () => {
    const out = ensureContrast(parseColor("#808080")!, parseColor("#7f7f7f")!, 21);
    expect(toHex(out)).toBe("#ffffff");
  });
});
