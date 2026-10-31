// Project time is wall-clock time with no time zone, like MS Project.
// We represent an instant as whole minutes since 1970-01-01T00:00 (computed with UTC math, so DST never applies).

export type Minute = number;

export const MIN_PER_DAY = 1440;

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/;

/** Parse `2026-11-02` or `2026-11-02T13:30`. Returns null if malformed. */
export function parseDateTime(s: string): Minute | null {
  const m = ISO.exec(s.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi] = m;
  const month = Number(mo) - 1;
  const ms = Date.UTC(Number(y), month, Number(d), Number(h ?? 0), Number(mi ?? 0));
  const check = new Date(ms);
  if (check.getUTCMonth() !== month || check.getUTCDate() !== Number(d)) return null; // e.g. 2026-02-30
  if (h !== undefined && (Number(h) > 23 || Number(mi) > 59)) return null;
  return ms / 60000;
}

/** True when the string carried only a date (no time of day). */
export const isDateOnly = (s: string) => !s.includes("T") && !s.trim().includes(" ");

const pad = (n: number) => String(n).padStart(2, "0");

export function formatDateTime(t: Minute): string {
  const d = new Date(t * 60000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export function formatDate(t: Minute): string {
  return formatDateTime(t).slice(0, 10);
}

export const dayOf = (t: Minute) => Math.floor(t / MIN_PER_DAY);
/** 0 = Sunday … 6 = Saturday. Day 0 (1970-01-01) was a Thursday. */
export const weekdayOf = (day: number) => (((day + 4) % 7) + 7) % 7;
