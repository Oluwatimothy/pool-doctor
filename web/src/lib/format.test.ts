import { describe, expect, it } from "vitest";
import { deviation, num, shortAddr, shortHash, STATUS_LABEL, STATUS_TONE, whole } from "./format";
import { Status } from "./engine";

describe("num: prices readable at any magnitude", () => {
  it("compacts millions and above", () => {
    expect(num(1_223_829_716_205)).toBe("1.22T");
    expect(num(5_644_018.84)).toBe("5.64M");
  });
  it("rounds hundreds to whole numbers and keeps cents below that", () => {
    expect(num(913_514.4)).toBe("913,514");
    expect(num(125.49)).toBe("125");
    expect(num(7.2797)).toBe("7.28");
  });
  it("keeps six decimals for small prices and switches to exponent for dust", () => {
    expect(num(0.003508)).toBe("0.003508");
    expect(num(0.0000046117)).toBe("4.61e-6");
  });
  it("handles zero, negatives and non-finite values", () => {
    expect(num(0)).toBe("0");
    expect(num(-2_500_000)).toBe("-2.5M");
    expect(num(Infinity)).toBe("—");
    expect(num(NaN)).toBe("—");
  });
});

describe("deviation: how a person reads a mispricing", () => {
  it("shows small deviations as signed percentages", () => {
    expect(deviation(0)).toBe("±0.00%");
    expect(deviation(12)).toBe("+0.12%");
    expect(deviation(-250)).toBe("−2.50%");
    expect(deviation(-9950)).toBe("−99.5%");
  });
  it("switches to a multiplier above +100% (the broken pool on diana)", () => {
    expect(deviation(13_397_413_671)).toBe("×1.34M");
    expect(deviation(10_000)).toBe("×2");
  });
  it("prints a dash for non-finite input", () => {
    expect(deviation(NaN)).toBe("—");
  });
});

describe("labels", () => {
  it("names every status and gives each a tone", () => {
    for (const s of [Status.STABLE, Status.WATCH, Status.FEVER, Status.CRITICAL, Status.FLATLINE, Status.UNKNOWN]) {
      expect(STATUS_LABEL[s]).toBeTruthy();
      expect(STATUS_TONE[s]).toMatch(/^(ok|warn|crit|flat|unk)$/);
    }
    expect(STATUS_LABEL[Status.UNKNOWN]).toBe("No second opinion");
  });
  it("converts base units and shortens hashes and addresses", () => {
    expect(whole(1_600_000n, 6)).toBe(1.6);
    expect(whole(4_611_768_096_433n, 18)).toBeCloseTo(4.61e-6, 8);
    expect(shortHash("0xc174afe6aee44dfe763a39165adbbe6716279f5d4cf6184802c87c651333f75f")).toBe("0xc174af…f75f");
    expect(shortHash("0C74A3C18A16060633EB6604C20A0C91280E209FA5441ADAFBE45844B3E05974")).toBe("0C74A3…5974");
    expect(shortAddr("qor1n4vnwzvdkaw898ntcpf9fpxclkenp9n4tfnh55")).toBe("qor1n4vn…tfnh55");
  });
});
