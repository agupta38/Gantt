import {
  formatDate,
  formatDep,
  formatDuration,
  type Committed,
  type Minute,
  type ProjectDiff,
  type Task,
} from "@simplegantt/core";
import type { ITask } from "@svar-ui/react-gantt";

// SVAR draws in whole local days; our schedule is in naive wall-clock minutes.

export const DAY_MS = 864e5;

/** Local midnight of the day containing t. */
export function dayDate(t: Minute): Date {
  const d = new Date(t * 60000);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** Local Date → naive minute at that day's midnight. */
export const dateToMinute = (d: Date): Minute => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 60000;

/** Whole-day index for pixel math (DST-proof). */
export const dayIndex = (d: Date) => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);

export const isoDay = (d: Date) => formatDate(dateToMinute(d));

/** Bar extent in whole days: a finish at 17:00 fills its day; milestones sit at the start or end of theirs. */
function barDates(t: Task, start: Minute, finish: Minute): { start: Date; end: Date } {
  if (t.kind === "milestone") {
    const day = dayDate(start);
    const at = start % 1440 >= 720 ? addDays(day, 1) : day;
    return { start: at, end: at };
  }
  const end = finish % 1440 === 0 ? dayDate(finish) : addDays(dayDate(finish), 1);
  return { start: dayDate(start), end: end > dayDate(start) ? end : addDays(dayDate(start), 1) };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Nov 2" — Intl formatting is too slow to call 10k times per render. */
export function shortDate(t: Minute): string {
  const d = new Date(t * 60000);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

export interface Row extends ITask {
  id: string;
  text: string;
  type: "task" | "summary" | "milestone";
  start: Date;
  end: Date;
  dur: string;
  progress: number;
  after: string;
  startLabel: string;
  slackDays: number;
  /** End of the slack line: the late finish, in bar days. */
  lateEnd: Date | null;
  isCritical: boolean;
  late: boolean;
  ghostStart: Date | null;
  ghostEnd: Date | null;
  newCritical: boolean;
}

export interface Link {
  id: string;
  source: string;
  target: string;
  type: "e2s" | "s2s" | "e2e" | "s2e";
}

const LINK_TYPE = { FS: "e2s", SS: "s2s", FF: "e2e", SF: "s2e" } as const;

export function toRows(c: Committed, accepted: Committed | null, diff: ProjectDiff | null): { rows: Row[]; links: Link[] } {
  const perDay = c.project.hoursPerDay * 60;
  const newlyCritical = new Set(diff?.newlyCritical ?? []);
  const acceptedById = accepted && new Map(accepted.project.tasks.map((t) => [t.id, t]));
  const rows = c.project.tasks.map((t): Row => {
    const s = c.schedule.tasks.get(t.id)!;
    const { start, end } = barDates(t, s.start, s.finish);
    const a = accepted?.schedule.tasks.get(t.id);
    const at = a && acceptedById!.get(t.id);
    const ghost = a && at && (a.start !== s.start || a.finish !== s.finish) ? barDates(at, a.start, a.finish) : null;
    const row: Row = {
      id: t.id,
      text: t.name,
      type: t.kind,
      start,
      end,
      open: true,
      progress: s.progress,
      dur:
        t.kind === "milestone" ? "0d" : formatDuration(t.kind === "summary" ? { minutes: s.duration, elapsed: false } : t.duration, c.project),
      after: t.after.map((d) => formatDep(d, c.project)).join(", "),
      startLabel: shortDate(s.start),
      slackDays: Math.max(0, Math.round((s.totalSlack / perDay) * 10) / 10),
      lateEnd: s.totalSlack > 0 && t.kind === "task" ? barDates(t, s.lateStart, s.lateFinish).end : null,
      isCritical: s.critical && t.kind !== "summary",
      late: s.totalSlack < 0 || (t.deadline !== undefined && s.finish > t.deadline),
      ghostStart: ghost?.start ?? null,
      ghostEnd: ghost?.end ?? null,
      newCritical: newlyCritical.has(t.id),
    };
    if (t.parent) row.parent = t.parent;
    return row;
  });
  const links = c.project.tasks.flatMap((t) =>
    t.after.map((d): Link => ({ id: `${d.from}>${t.id}`, source: d.from, target: t.id, type: LINK_TYPE[d.type] })),
  );
  return { rows, links };
}

export const linkDepType = (type: string) => (({ e2s: "FS", s2s: "SS", e2e: "FF", s2e: "SF" }) as const)[type as Link["type"]] ?? "FS";

/** Identity of the tree: when this changes SVAR must reload instead of patching. */
export const structureKey = (rows: Row[]) => rows.map((r) => `${r.id}<${r.parent ?? ""}`).join("|");
