import { describe, expect, test } from "bun:test";
import { formatDuration, parseDep, parseDuration } from "../src/duration";

const u = { hoursPerDay: 8, daysPerWeek: 5 };

describe("parseDuration", () => {
  test("working units", () => {
    expect(parseDuration("4h", u)).toEqual({ minutes: 240, elapsed: false });
    expect(parseDuration("5d", u)).toEqual({ minutes: 2400, elapsed: false });
    expect(parseDuration("2w", u)).toEqual({ minutes: 4800, elapsed: false });
    expect(parseDuration("1.5d", u)).toEqual({ minutes: 720, elapsed: false });
    expect(parseDuration("90m", u)).toEqual({ minutes: 90, elapsed: false });
    expect(parseDuration("1mo", u)).toEqual({ minutes: 20 * 480, elapsed: false });
    expect(parseDuration(2, u)).toEqual({ minutes: 960, elapsed: false }); // bare number = days
    expect(parseDuration("0", u)).toEqual({ minutes: 0, elapsed: false });
  });
  test("elapsed units", () => {
    expect(parseDuration("3ed", u)).toEqual({ minutes: 4320, elapsed: true });
    expect(parseDuration("12eh", u)).toEqual({ minutes: 720, elapsed: true });
  });
  test("rejects garbage", () => {
    for (const bad of ["", "d", "5 days", "-1d", "1x", "1.d"]) expect(parseDuration(bad, u)).toBeNull();
  });
  test("formats back to the natural unit", () => {
    expect(formatDuration({ minutes: 2400, elapsed: false }, u)).toBe("5d");
    expect(formatDuration({ minutes: 720, elapsed: false }, u)).toBe("1.5d");
    expect(formatDuration({ minutes: 240, elapsed: false }, u)).toBe("4h");
    expect(formatDuration({ minutes: 90, elapsed: false }, u)).toBe("1.5h");
    expect(formatDuration({ minutes: 4320, elapsed: true }, u)).toBe("3ed");
  });
});

describe("parseDep", () => {
  const ids = new Set(["api", "db", "spec", "brief-ok", "phase"]);
  test("types and lags", () => {
    expect(parseDep("api", ids, u)).toEqual({ from: "api", type: "FS", lag: { kind: "work", minutes: 0 } });
    expect(parseDep("api.SS+2d", ids, u)).toEqual({ from: "api", type: "SS", lag: { kind: "work", minutes: 960 } });
    expect(parseDep("api.ff-1d", ids, u)).toEqual({ from: "api", type: "FF", lag: { kind: "work", minutes: -480 } });
    expect(parseDep("db+1ed", ids, u)).toEqual({ from: "db", type: "FS", lag: { kind: "elapsed", minutes: 1440 } });
    expect(parseDep("spec.SS+50%", ids, u)).toEqual({ from: "spec", type: "SS", lag: { kind: "percent", value: 50 } });
  });
  test("ids containing dashes", () => {
    expect(parseDep("brief-ok", ids, u)?.from).toBe("brief-ok");
    expect(parseDep("phase-2d", ids, u)).toEqual({ from: "phase", type: "FS", lag: { kind: "work", minutes: -960 } });
    expect(parseDep("phase-2d", new Set(["phase-2d"]), u)?.from).toBe("phase-2d");
  });
});
