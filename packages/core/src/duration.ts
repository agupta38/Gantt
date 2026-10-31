import type { DepType, Duration, Lag } from "./model";

export interface Units {
  hoursPerDay: number;
  daysPerWeek: number;
}

const UNIT_MINUTES = (u: Units): Record<string, number> => ({
  m: 1,
  h: 60,
  d: u.hoursPerDay * 60,
  w: u.daysPerWeek * u.hoursPerDay * 60,
  mo: 20 * u.hoursPerDay * 60, // MS Project's default: 20 days per month
});
const ELAPSED_MINUTES: Record<string, number> = { m: 1, h: 60, d: 1440, w: 10080, mo: 43200 };

const DURATION = /^(\d+(?:\.\d+)?)\s*(e?)(mo|m|h|d|w)$/i;

/** Parse `4h`, `5d`, `2w`, `1.5d`, `3ed` (elapsed). A bare number means days. */
export function parseDuration(input: string | number, units: Units): Duration | null {
  if (typeof input === "number") return input >= 0 ? { minutes: Math.round(input * units.hoursPerDay * 60), elapsed: false } : null;
  const s = input.trim();
  if (/^\d+(\.\d+)?$/.test(s)) return parseDuration(Number(s), units);
  const m = DURATION.exec(s);
  if (!m) return null;
  const [, n, e, unit] = m;
  const elapsed = e === "e" || e === "E";
  const per = elapsed ? ELAPSED_MINUTES[unit!.toLowerCase()]! : UNIT_MINUTES(units)[unit!.toLowerCase()]!;
  return { minutes: Math.round(Number(n) * per), elapsed };
}

/** Format working minutes back into the most natural unit (`2w`, `3d`, `4h`, `90m`). */
export function formatDuration(d: Duration, units: Units): string {
  const per = d.elapsed ? ELAPSED_MINUTES : UNIT_MINUTES(units);
  const suffix = d.elapsed ? "e" : "";
  for (const u of ["d", "h", "m"] as const) {
    const n = d.minutes / per[u]!;
    if (Number.isInteger(n * 100) && (n >= 1 || u === "m")) return `${+n.toFixed(2)}${suffix}${u}`;
  }
  return `${d.minutes}${suffix}m`;
}

const DEP = /^(.+?)(?:\.(FS|SS|FF|SF))?(?:([+-])(\d+(?:\.\d+)?)\s*(%|e?(?:mo|m|h|d|w)))?$/i;

/**
 * Parse a dependency reference: `api`, `api.SS`, `api+2d`, `api.FF-1d`, `db+1ed`, `spec+50%`.
 * Task ids may contain `-`, so a known id always wins over reading its tail as a lead (`phase-2d`).
 */
export function parseDep(input: string, knownIds: ReadonlySet<string>, units: Units): { from: string; type: DepType; lag: Lag } | null {
  const s = input.trim();
  if (knownIds.has(s)) return { from: s, type: "FS", lag: { kind: "work", minutes: 0 } };
  const m = DEP.exec(s);
  if (!m) return null;
  const [, from, type, sign, num, unit] = m;
  const dir = sign === "-" ? -1 : 1;
  let lag: Lag = { kind: "work", minutes: 0 };
  if (num !== undefined) {
    if (unit === "%") lag = { kind: "percent", value: dir * Number(num) };
    else {
      const d = parseDuration(`${num}${unit}`, units);
      if (!d) return null;
      lag = d.elapsed ? { kind: "elapsed", minutes: dir * d.minutes } : { kind: "work", minutes: dir * d.minutes };
    }
  }
  return { from: from!, type: (type?.toUpperCase() ?? "FS") as DepType, lag };
}

/** Inverse of parseDep: `api`, `api.SS+2d`, `db+1ed`, `spec+50%`. */
export function formatDep(dep: { from: string; type: DepType; lag: Lag }, units: Units): string {
  const type = dep.type === "FS" ? "" : `.${dep.type}`;
  const lag = dep.lag;
  let lagText = "";
  if (lag.kind === "percent" && lag.value !== 0) lagText = `${lag.value > 0 ? "+" : "-"}${Math.abs(lag.value)}%`;
  else if (lag.kind !== "percent" && lag.minutes !== 0)
    lagText = `${lag.minutes > 0 ? "+" : "-"}${formatDuration({ minutes: Math.abs(lag.minutes), elapsed: lag.kind === "elapsed" }, units)}`;
  return `${dep.from}${type}${lagText}`;
}
