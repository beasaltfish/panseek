import { describe, expect, it } from "vitest";
import { WindowError, isInWindow, parseIsoDate, resolveWindow } from "../../src/core/window.js";

const now = new Date("2026-12-21T08:00:00Z");

describe("resolveWindow", () => {
  it("defaults to the last 30 days UTC", () => {
    expect(resolveWindow({}, now)).toEqual({ since: "2026-11-21", until: "2026-12-21" });
  });
  it("supports explicit days", () => {
    expect(resolveWindow({ days: 7 }, now)).toEqual({ since: "2026-12-14", until: "2026-12-21" });
  });
  it("supports inclusive from/to", () => {
    expect(resolveWindow({ from: "2026-11-01", to: "2026-11-30" }, now)).toEqual({
      since: "2026-11-01",
      until: "2026-11-30",
    });
  });
  it("rejects mixing days with from/to, half ranges, bad dates, and reversed ranges", () => {
    expect(() => resolveWindow({ days: 7, from: "2026-11-01", to: "2026-11-30" }, now)).toThrow(WindowError);
    expect(() => resolveWindow({ from: "2026-11-01" }, now)).toThrow(WindowError);
    expect(() => resolveWindow({ from: "2026-02-30", to: "2026-03-01" }, now)).toThrow(WindowError);
    expect(() => resolveWindow({ from: "2026-12-01", to: "2026-11-01" }, now)).toThrow(WindowError);
    expect(() => resolveWindow({ days: 0 }, now)).toThrow(WindowError);
  });
});

describe("parseIsoDate & isInWindow", () => {
  const win = { since: "2026-11-21", until: "2026-12-21" };
  it("parses date and datetime strings into UTC YYYY-MM-DD and rejects garbage", () => {
    expect(parseIsoDate("2026-12-02T23:30:00Z")).toBe("2026-12-02");
    expect(parseIsoDate("2026-12-02")).toBe("2026-12-02");
    expect(parseIsoDate("not-a-date")).toBeUndefined();
    expect(parseIsoDate("2026-02-30")).toBeUndefined();
  });
  it("checks inclusive UTC bounds", () => {
    expect(isInWindow("2026-11-21T00:00:00Z", win)).toBe(true);
    expect(isInWindow("2026-12-21T23:59:59Z", win)).toBe(true);
    expect(isInWindow("2026-11-20T23:59:59Z", win)).toBe(false);
    expect(isInWindow("invalid", win)).toBe(false);
    expect(isInWindow(undefined, win)).toBe(false);
  });
});
