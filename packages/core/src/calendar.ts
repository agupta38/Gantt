import { dayOf, MIN_PER_DAY, weekdayOf, type Minute } from "./time";

/** Working periods within a day, as [start, end) minutes after midnight, sorted and non-overlapping. */
export type DayHours = readonly (readonly [number, number])[];

export interface CalendarSpec {
  /** Working hours per weekday, index 0 = Sunday. Empty = non-working day. */
  week: readonly DayHours[];
  /** Non-working days (day numbers since epoch). */
  holidays: ReadonlySet<number>;
}

const NONE: DayHours = [];
// Searches never need to cross more than this many days; a calendar this empty is invalid input.
const MAX_SCAN_DAYS = 366 * 50;

/**
 * Working-time arithmetic. Two snapping rules, matching MS Project:
 * - a *start* is the earliest moment work can happen (Mon 17:00 → Tue 08:00)
 * - a *finish* is the latest moment work can have ended (Tue 08:00 → Mon 17:00)
 */
export class Calendar {
  readonly minutesPerWeek: number;
  private cum: number[] = []; // cum[i] = working minutes from start of day `base` to start of day base+i
  private base = 0;

  constructor(readonly spec: CalendarSpec) {
    this.minutesPerWeek = spec.week.reduce((sum, d) => sum + d.reduce((s, [a, b]) => s + b - a, 0), 0);
    if (this.minutesPerWeek === 0) throw new Error("calendar has no working time");
  }

  hours(day: number): DayHours {
    if (this.spec.holidays.has(day)) return NONE;
    return this.spec.week[weekdayOf(day)] ?? NONE;
  }

  /** Earliest instant ≥ t at which work can be happening. */
  nextWorking(t: Minute): Minute {
    let day = dayOf(t);
    let off = t - day * MIN_PER_DAY;
    for (let i = 0; i < MAX_SCAN_DAYS; i++, day++, off = 0) {
      for (const [s, e] of this.hours(day)) if (off < e) return day * MIN_PER_DAY + Math.max(off, s);
    }
    throw new Error("no working time found");
  }

  /** Latest instant ≤ t at which work can have just ended. */
  prevWorking(t: Minute): Minute {
    let day = dayOf(t);
    let off = t - day * MIN_PER_DAY;
    if (off === 0) (day--, (off = MIN_PER_DAY));
    for (let i = 0; i < MAX_SCAN_DAYS; i++, day--, off = MIN_PER_DAY) {
      const h = this.hours(day);
      for (let k = h.length - 1; k >= 0; k--) {
        const [s, e] = h[k]!;
        if (off > s) return day * MIN_PER_DAY + Math.min(off, e);
      }
    }
    throw new Error("no working time found");
  }

  /** Finish instant after `work` working minutes starting at t (negative work goes backwards via sub). */
  add(t: Minute, work: number): Minute {
    if (work === 0) return t;
    if (work < 0) return this.sub(t, -work);
    let cursor = this.nextWorking(t);
    let day = dayOf(cursor);
    let off = cursor - day * MIN_PER_DAY;
    let left = work;
    for (let i = 0; i < MAX_SCAN_DAYS; i++, day++, off = 0) {
      for (const [s, e] of this.hours(day)) {
        if (e <= off) continue;
        const from = Math.max(off, s);
        if (left <= e - from) return day * MIN_PER_DAY + from + left;
        left -= e - from;
      }
    }
    throw new Error("no working time found");
  }

  /** Start instant such that `work` working minutes end at t. */
  sub(t: Minute, work: number): Minute {
    if (work === 0) return t;
    if (work < 0) return this.add(t, -work);
    const cursor = this.prevWorking(t);
    let day = dayOf(cursor);
    let off = cursor - day * MIN_PER_DAY;
    if (off === 0) (day--, (off = MIN_PER_DAY));
    let left = work;
    for (let i = 0; i < MAX_SCAN_DAYS; i++, day--, off = MIN_PER_DAY) {
      const h = this.hours(day);
      for (let k = h.length - 1; k >= 0; k--) {
        const [s, e] = h[k]!;
        if (s >= off) continue;
        const to = Math.min(off, e);
        if (left <= to - s) return day * MIN_PER_DAY + to - left;
        left -= to - s;
      }
    }
    throw new Error("no working time found");
  }

  /** Working minutes in [a, b); negative when b < a. */
  workBetween(a: Minute, b: Minute): number {
    return this.workUntil(b) - this.workUntil(a);
  }

  /** Working minutes from an arbitrary fixed origin to t (only differences are meaningful). */
  private workUntil(t: Minute): number {
    const day = dayOf(t);
    const off = t - day * MIN_PER_DAY;
    let within = 0;
    for (const [s, e] of this.hours(day)) if (off > s) within += Math.min(off, e) - s;
    return this.cumAt(day) + within;
  }

  private cumAt(day: number): number {
    if (this.cum.length === 0 || day < this.base) this.rebuild(day - 3650, Math.max(day, this.base + this.cum.length));
    while (day - this.base >= this.cum.length) this.extend();
    return this.cum[day - this.base]!;
  }

  private rebuild(from: number, to: number) {
    this.base = from;
    this.cum = [0];
    while (this.base + this.cum.length <= to) this.extend();
  }

  private extend() {
    const i = this.cum.length;
    const prev = this.base + i - 1;
    this.cum.push(this.cum[i - 1]! + this.hours(prev).reduce((s, [a, b]) => s + b - a, 0));
  }
}

export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

/** MS Project's "Standard" calendar: Mon–Fri, 08:00–12:00 and 13:00–17:00. */
export function standardSpec(): CalendarSpec {
  const day: DayHours = [[480, 720], [780, 1020]];
  return { week: [NONE, day, day, day, day, day, NONE], holidays: new Set() };
}
