import { MIN_PER_DAY, type Minute } from "../time";

/** A sheet: header row plus data rows, all strings (or Dates/numbers from XLSX cells). */
export type Cell = string | number | Date | null;
export interface Sheet {
  header: string[];
  rows: Cell[][];
}

// ---------- CSV (RFC 4180) ----------

const needsQuote = /[",\r\n]|^\s|\s$/;

export function toCsv(header: string[], rows: Cell[][]): string {
  const cell = (v: Cell) => {
    if (v === null || v === undefined) return "";
    const s = v instanceof Date ? isoDate(v) : String(v);
    return needsQuote.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // CRLF and a BOM: what Excel and most importers expect.
  return "\uFEFF" + [header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

export function parseCsv(text: string): Sheet {
  const src = text.replace(/^\uFEFF/, "");
  // Sniff the delimiter from the first line (European Excel writes semicolons).
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const delim = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length] as const).sort((a, b) => b[1] - a[1])[0]![0];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') (field += '"'), i++;
        else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delim) row.push(field), (field = "");
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field), rows.push(row), (row = []), (field = "");
    } else field += ch;
  }
  if (field !== "" || row.length) row.push(field), rows.push(row);
  const nonEmpty = rows.filter((r) => r.some((c) => c.trim() !== ""));
  return { header: (nonEmpty[0] ?? []).map((h) => h.trim()), rows: nonEmpty.slice(1) };
}

// ---------- column lookup ----------

/** Lowercase, drop punctuation and spacing: "Start Date", "start_date", "Start date:" → "startdate". */
export const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9%]/g, "");

/** Index of the first header matching any alias (normalized), or -1. */
export function column(header: string[], ...aliases: string[]): number {
  const h = header.map(norm);
  for (const a of aliases) {
    const i = h.indexOf(norm(a));
    if (i >= 0) return i;
  }
  return -1;
}

/** All columns whose header matches (Jira repeats headers for multi-value fields). */
export function columns(header: string[], ...aliases: string[]): number[] {
  const want = new Set(aliases.map(norm));
  return header.map((h, i) => (want.has(norm(h)) ? i : -1)).filter((i) => i >= 0);
}

export const text = (v: Cell | undefined): string => (v === null || v === undefined ? "" : v instanceof Date ? isoDate(v) : String(v).trim());

// ---------- dates ----------

const pad = (n: number) => String(n).padStart(2, "0");
export const isoDate = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

/** A Date carrying naive wall-clock time in its UTC fields (how we treat XLSX dates too). */
export const minuteToDate = (t: Minute) => new Date(t * 60000);
export const dateToMinute = (d: Date): Minute => Math.round(d.getTime() / 60000);

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export interface ParsedWhen {
  t: Minute;
  /** True when the value had no time of day. */
  dateOnly: boolean;
}

/**
 * Accepts the date formats importers meet in practice:
 * 2026-11-02, 2026-11-02T08:00(:00), 11/2/2026, 11/2/26, Mon 11/2/26 8:00 AM (MS Project),
 * 02.11.2026 (European), 2/Nov/26 (Jira), Nov 2, 2026, 2 November 2026. Slashes are read month-first
 * unless that's impossible (13/02/2026).
 */
export function parseWhen(v: Cell | undefined): ParsedWhen | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) {
    const t = dateToMinute(v);
    return { t, dateOnly: t % MIN_PER_DAY === 0 };
  }
  let s = String(v).trim().replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+/i, "");
  if (!s) return null;
  let time = 0;
  let hasTime = false;
  const tm = /[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*([ap]\.?m\.?)?\s*(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(s);
  if (tm) {
    let h = Number(tm[1]);
    const ap = tm[4]?.[0]?.toLowerCase();
    if (ap === "p" && h < 12) h += 12;
    if (ap === "a" && h === 12) h = 0;
    time = h * 60 + Number(tm[2]);
    hasTime = true;
    s = s.slice(0, tm.index).trim();
  }
  let y: number, m: number, d: number;
  let r: RegExpExecArray | null;
  if ((r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(s))) {
    let [a, b] = [Number(r[1]), Number(r[2])];
    if (a > 12 && b <= 12) [a, b] = [b, a];
    [m, d, y] = [a, b, Number(r[3])];
  } else if ((r = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/.exec(s))) [d, m, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})[\s/-]([a-z]{3,})\.?[\s/-](\d{2}|\d{4})$/i.exec(s))) [d, m, y] = [Number(r[1]), monthOf(r[2]!), Number(r[3])];
  else if ((r = /^([a-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})$/i.exec(s))) [m, d, y] = [monthOf(r[1]!), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s))) [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else return null;
  if (y < 100) y += 2000;
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const ms = Date.UTC(y, m - 1, d);
  if (new Date(ms).getUTCDate() !== d) return null;
  return { t: ms / 60000 + time, dateOnly: !hasTime };
}

function monthOf(s: string): number {
  const i = MONTHS.indexOf(s.slice(0, 3).toLowerCase());
  return i < 0 ? NaN : i + 1;
}

// ---------- durations ----------

/**
 * "5d", "5 days", "3.5 hrs", "2w", "1 day?", "4 edays", "PT40H0M0S", "3", Jira seconds (with `seconds`).
 * Returns working (or elapsed) minutes.
 */
export function parseDurationText(v: Cell | undefined, hoursPerDay: number, opts: { bareUnit?: "d" | "h" | "s" } = {}): { minutes: number; elapsed: boolean } | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return scale(v, opts.bareUnit ?? "d", false, hoursPerDay);
  const s = String(v).trim().toLowerCase().replace(/\?$/, "").trim();
  const iso = /^p(?:(\d+(?:\.\d+)?)d)?t?(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(s);
  if (iso && s !== "p" && s !== "pt") {
    const minutes = Number(iso[1] ?? 0) * 24 * 60 + Number(iso[2] ?? 0) * 60 + Number(iso[3] ?? 0) + Number(iso[4] ?? 0) / 60;
    return { minutes: Math.round(minutes), elapsed: false };
  }
  if (/^-?\d+(\.\d+)?$/.test(s)) return scale(Number(s), opts.bareUnit ?? "d", false, hoursPerDay);
  const m = /^(\d+(?:\.\d+)?)\s*(e)?\s*(mins?|minutes?|m|hrs?|hours?|h|days?|d|wks?|weeks?|w|mons?|months?|mo)$/.exec(s.replace(/^(\d+(?:\.\d+)?)\s*(e)(?=[a-z])/, "$1 $2"));
  if (!m) return null;
  const u = m[3]!;
  const unit = u.startsWith("mo") ? "mo" : u.startsWith("m") ? "m" : u.startsWith("h") ? "h" : u.startsWith("d") ? "d" : "w";
  return scale(Number(m[1]), unit, !!m[2], hoursPerDay);
}

function scale(n: number, unit: string, elapsed: boolean, hoursPerDay: number): { minutes: number; elapsed: boolean } {
  const per: Record<string, number> = elapsed
    ? { s: 1 / 60, m: 1, h: 60, d: 1440, w: 10080, mo: 43200 }
    : { s: 1 / 60, m: 1, h: 60, d: hoursPerDay * 60, w: hoursPerDay * 300, mo: hoursPerDay * 1200 };
  return { minutes: Math.round(n * per[unit]!), elapsed };
}

/** "75%", "75", 0.75 (fraction from spreadsheets) → 75. */
export function parsePercent(v: Cell | undefined): number | undefined {
  if (v === null || v === undefined || v === "") return undefined;
  if (typeof v === "number") return v <= 1 && v > 0 && !Number.isInteger(v) ? Math.round(v * 100) : Math.round(v);
  const n = Number.parseFloat(String(v).replace("%", ""));
  return Number.isFinite(n) ? Math.round(n) : undefined;
}
