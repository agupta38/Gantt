import { describe, expect, test } from "bun:test";
import { Calendar, standardSpec } from "../src/calendar";
import { formatDateTime, parseDateTime } from "../src/time";

const cal = new Calendar(standardSpec());
const t = (s: string) => parseDateTime(s)!;
const f = formatDateTime;

describe("Calendar (Standard: Mon–Fri 08–12, 13–17)", () => {
  test("nextWorking snaps a start forward", () => {
    expect(f(cal.nextWorking(t("2026-11-06T17:00")))).toBe("2026-11-09T08:00"); // Fri end → Mon
    expect(f(cal.nextWorking(t("2026-11-02T12:30")))).toBe("2026-11-02T13:00"); // lunch
    expect(f(cal.nextWorking(t("2026-11-07")))).toBe("2026-11-09T08:00"); // Saturday
    expect(f(cal.nextWorking(t("2026-11-02T10:15")))).toBe("2026-11-02T10:15"); // already working
  });

  test("prevWorking snaps a finish backward", () => {
    expect(f(cal.prevWorking(t("2026-11-09T08:00")))).toBe("2026-11-06T17:00"); // Mon start → Fri end
    expect(f(cal.prevWorking(t("2026-11-02T13:00")))).toBe("2026-11-02T12:00");
    expect(f(cal.prevWorking(t("2026-11-03")))).toBe("2026-11-02T17:00"); // midnight
    expect(f(cal.prevWorking(t("2026-11-02T17:00")))).toBe("2026-11-02T17:00");
  });

  test("add lands on finish instants, never the next morning", () => {
    expect(f(cal.add(t("2026-11-02T08:00"), 8 * 60))).toBe("2026-11-02T17:00");
    expect(f(cal.add(t("2026-11-06T13:00"), 8 * 60))).toBe("2026-11-09T12:00"); // over the weekend
    expect(f(cal.add(t("2026-11-02T17:00"), 60))).toBe("2026-11-03T09:00");
    expect(f(cal.add(t("2026-11-02T17:00"), 0))).toBe("2026-11-02T17:00");
  });

  test("sub lands on start instants", () => {
    expect(f(cal.sub(t("2026-11-02T17:00"), 8 * 60))).toBe("2026-11-02T08:00");
    expect(f(cal.sub(t("2026-11-09T09:00"), 2 * 60))).toBe("2026-11-06T16:00");
    expect(f(cal.add(t("2026-11-04T17:00"), -8 * 60))).toBe("2026-11-04T08:00"); // negative add = sub
  });

  test("workBetween counts working minutes", () => {
    expect(cal.workBetween(t("2026-11-02T08:00"), t("2026-11-09T08:00"))).toBe(40 * 60);
    expect(cal.workBetween(t("2026-11-06T16:00"), t("2026-11-09T09:00"))).toBe(2 * 60);
    expect(cal.workBetween(t("2026-11-09T09:00"), t("2026-11-06T16:00"))).toBe(-2 * 60);
    expect(cal.workBetween(t("2020-01-06T08:00"), t("2030-01-07T08:00"))).toBe(522 * 40 * 60); // exactly 522 weeks
  });

  test("holidays are skipped", () => {
    const spec = standardSpec();
    const holiday = Math.floor(t("2026-11-03") / 1440);
    const h = new Calendar({ ...spec, holidays: new Set([holiday]) });
    expect(f(h.add(t("2026-11-02T08:00"), 16 * 60))).toBe("2026-11-04T17:00");
    expect(h.workBetween(t("2026-11-02T08:00"), t("2026-11-05T08:00"))).toBe(16 * 60);
  });

  test("a calendar with no working time is rejected", () => {
    expect(() => new Calendar({ week: [[], [], [], [], [], [], []], holidays: new Set() })).toThrow();
  });
});
