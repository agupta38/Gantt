import { Document, isMap, isSeq } from "yaml";
import { Calendar, standardSpec } from "../calendar";
import { formatDuration, type Units } from "../duration";
import { EditError, slugify, validateText, type Committed } from "../edit";
import type { DepType } from "../model";
import { dayOf, formatDate, formatDateTime, MIN_PER_DAY, parseDateTime, type Minute } from "../time";

/**
 * Format-neutral plan that importers produce. `draftToYaml` turns it into a valid `*.gantt.yaml`:
 * it picks ids, keeps dates that dependencies alone wouldn't reproduce, and validates the result.
 */
export interface Draft {
  name: string;
  /** Project start; defaults to the earliest task start. */
  start?: Minute;
  hoursPerDay?: number;
  calendar?: DraftCalendar;
  resources: DraftResource[];
  /** Display order; parents come before their children. */
  tasks: DraftTask[];
}

export interface DraftCalendar {
  workdays: ("sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat")[];
  /** Working periods as minutes after midnight, e.g. [[480, 720], [780, 1020]]. */
  hours: [number, number][];
  /** Non-working days as [from, to] dates (inclusive), YYYY-MM-DD. */
  holidays: [string, string][];
}

export interface DraftResource {
  key: string;
  name: string;
  maxUnits?: number;
}

export interface DraftLag {
  kind: "work" | "elapsed" | "percent";
  /** Minutes for work/elapsed lags, percent for percent lags. Negative = lead. */
  value: number;
}

export interface DraftTask {
  /** Identity in the source file (row number, UID, issue key…); used to resolve parents and links. */
  key: string;
  /** Preferred id if the source has a readable one. */
  id?: string;
  name: string;
  parentKey?: string;
  milestone?: boolean;
  /** Working minutes (or calendar minutes when elapsed). */
  duration?: number;
  elapsed?: boolean;
  start?: Minute;
  finish?: Minute;
  /** Keep dates exactly as given: becomes a manually scheduled task. */
  manual?: boolean;
  deps: { fromKey: string; type: DepType; lag?: DraftLag }[];
  constraint?: { type: "ASAP" | "ALAP" | "SNET" | "SNLT" | "FNET" | "FNLT" | "MSO" | "MFO"; date?: Minute };
  deadline?: Minute;
  progress?: number;
  assign: { resourceKey: string; units: number }[];
  notes?: string;
}

export interface ImportResult {
  text: string;
  committed: Committed;
  warnings: string[];
}

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const STANDARD_HOURS: [number, number][] = [[480, 720], [780, 1020]];
const WEEK = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** A date-only string when the time is midnight, else a full timestamp. */
const when = (t: Minute) => (t % MIN_PER_DAY === 0 ? formatDate(t) : formatDateTime(t));

/** Importing into an existing plan: keep its ids for tasks and resources that match by name. */
export interface Existing {
  taskIds: Map<string, string>; // lowercase name → id (names unique in the plan)
  resourceIds: Map<string, string>;
}

export function draftToYaml(draft: Draft, source: string, warnings: string[] = [], existing?: Existing): ImportResult {
  const hoursPerDay = draft.hoursPerDay ?? 8;
  const calendar = new Calendar(
    draft.calendar
      ? {
          week: WEEK.map((d) => (draft.calendar!.workdays.includes(d) ? draft.calendar!.hours : [])),
          holidays: new Set(draft.calendar.holidays.flatMap(([a, b]) => dayRange(a, b))),
        }
      : standardSpec(),
  );
  const units: Units = { hoursPerDay, daysPerWeek: 5 };
  const tasks = draft.tasks.filter((t) => t.name.trim());
  if (!tasks.length) throw new EditError(`no tasks found in ${source}`);

  // ---- ids ----
  const taken = new Set<string>();
  const unique = (base: string) => {
    let id = base;
    for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
    taken.add(id);
    return id;
  };
  const idOf = new Map<string, string>();
  const draftNames = new Map<string, number>();
  for (const t of tasks) draftNames.set(t.name.trim().toLowerCase(), (draftNames.get(t.name.trim().toLowerCase()) ?? 0) + 1);
  for (const t of tasks) {
    const nm = t.name.trim().toLowerCase();
    const kept = draftNames.get(nm) === 1 ? existing?.taskIds.get(nm) : undefined;
    const preferred = kept ?? (t.id && ID.test(t.id) && !/^\d+$/.test(t.id) ? t.id.toLowerCase() : slugify(t.name));
    idOf.set(t.key, unique(preferred));
  }
  const resId = new Map<string, string>();
  const resTaken = new Set<string>();
  for (const r of draft.resources) {
    const kept = existing?.resourceIds.get((r.name || r.key).trim().toLowerCase());
    if (kept && !resTaken.has(kept)) {
      resTaken.add(kept);
      resId.set(r.key, kept);
      continue;
    }
    let id = slugify(r.name || r.key);
    for (let i = 2; resTaken.has(id); i++) id = `${slugify(r.name || r.key)}-${i}`;
    resTaken.add(id);
    resId.set(r.key, id);
  }

  // ---- hierarchy ----
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  const hasKids = new Set<string>();
  for (const t of tasks) {
    if (t.parentKey !== undefined && !byKey.has(t.parentKey)) {
      warnings.push(`"${t.name}": parent "${t.parentKey}" not found; placed at the top level`);
      t.parentKey = undefined;
    }
    if (t.parentKey !== undefined) hasKids.add(t.parentKey);
  }
  // Parents must come before children in the file.
  const ordered: DraftTask[] = [];
  const placed = new Set<string>();
  const kids = new Map<string | undefined, DraftTask[]>();
  for (const t of tasks) (kids.get(t.parentKey) ?? kids.set(t.parentKey, []).get(t.parentKey)!).push(t);
  const place = (parent: string | undefined) => {
    for (const t of kids.get(parent) ?? []) {
      if (placed.has(t.key)) continue;
      placed.add(t.key);
      ordered.push(t);
      place(t.key);
    }
  };
  place(undefined);
  for (const t of tasks) if (!placed.has(t.key)) {
    warnings.push(`"${t.name}": parent chain loops; placed at the top level`);
    t.parentKey = undefined;
    placed.add(t.key);
    ordered.push(t);
    place(t.key);
  }

  // ---- project start ----
  const starts = ordered.map((t) => t.start).filter((s): s is number => s !== undefined);
  let start = draft.start ?? (starts.length ? Math.min(...starts) : undefined);
  if (start === undefined) {
    const now = new Date();
    start = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 60000;
    warnings.push(`${source} has no dates; the plan starts today`);
  }

  // ---- tasks ----
  const ancestorsHaveDeps = (t: DraftTask): boolean => {
    for (let p = t.parentKey && byKey.get(t.parentKey); p; p = p.parentKey ? byKey.get(p.parentKey) : undefined) if (p.deps.length) return true;
    return false;
  };
  const lagText = (l: DraftLag | undefined) => {
    if (!l || l.value === 0) return "";
    const sign = l.value < 0 ? "-" : "+";
    if (l.kind === "percent") return `${sign}${Math.abs(l.value)}%`;
    return sign + formatDuration({ minutes: Math.abs(Math.round(l.value)), elapsed: l.kind === "elapsed" }, units);
  };

  let pinned = 0;
  const out = ordered.map((t) => {
    const id = idOf.get(t.key)!;
    const o: Record<string, unknown> = { id, name: t.name.trim().replace(/\s+/g, " ") };
    if (t.parentKey !== undefined) o.parent = idOf.get(t.parentKey);
    const summary = hasKids.has(t.key);
    const deps = t.deps
      .filter((d) => {
        if (byKey.has(d.fromKey) && d.fromKey !== t.key) return true;
        warnings.push(`"${t.name}": dependency on "${d.fromKey}" not found; dropped`);
        return false;
      })
      // Our engine (like MS Project) only allows finish-to-start links on summaries.
      .filter((d) => {
        if (d.type === "FS" || (!summary && !hasKids.has(d.fromKey))) return true;
        warnings.push(`"${t.name}": ${d.type} link with summary task "${byKey.get(d.fromKey)!.name}" changed to finish-to-start`);
        d.type = "FS";
        return true;
      })
      .filter((d, i, all) => all.findIndex((x) => x.fromKey === d.fromKey) === i)
      .map((d) => `${idOf.get(d.fromKey)}${d.type === "FS" ? "" : `.${d.type}`}${lagText(d.lag)}`);

    if (!summary && !(t.manual && t.start !== undefined && t.finish !== undefined && !t.milestone)) {
      let minutes = t.duration;
      if (minutes === undefined && t.start !== undefined && t.finish !== undefined && !t.manual) {
        const raw = t.elapsed ? t.finish - t.start : calendar.workBetween(calendar.nextWorking(t.start), t.finish);
        minutes = raw <= 0 ? (t.milestone ? 0 : hoursPerDay * 60) : roundMinutes(raw, hoursPerDay);
      }
      if (t.milestone || minutes === 0) o.milestone = true;
      else if (minutes !== undefined) o.duration = formatDuration({ minutes, elapsed: !!t.elapsed }, units);
      else if (!t.manual) o.duration = "1d";
    }
    if (deps.length) o.after = deps.length === 1 ? deps[0] : deps;

    if (t.manual && !summary && t.start !== undefined) {
      o.manual = true;
      o.start = when(t.start);
      if (t.finish !== undefined && !t.milestone) o.finish = when(t.finish);
    } else if (t.constraint && t.constraint.type !== "ASAP") {
      o.constraint = t.constraint.date === undefined ? t.constraint.type : `${t.constraint.type} ${when(t.constraint.date)}`;
    } else if (!summary && !deps.length && !ancestorsHaveDeps(t) && t.start !== undefined && t.start > start) {
      // Nothing else would put the task on this date: pin it, like MS Project does when you drag a bar.
      o.constraint = `SNET ${when(t.start)}`;
      pinned++;
    }
    if (t.deadline !== undefined) o.deadline = when(t.deadline);
    if (t.progress && !summary) o.progress = Math.max(0, Math.min(100, Math.round(t.progress)));
    const assign = t.assign
      .filter((a) => resId.has(a.resourceKey))
      .map((a) => (Math.abs(a.units - 1) < 1e-6 ? resId.get(a.resourceKey)! : `${resId.get(a.resourceKey)}@${Math.round(a.units * 100)}%`));
    if (assign.length && !summary) o.assign = assign;
    if (t.notes?.trim()) o.notes = t.notes.trim();
    return o;
  });
  if (pinned) warnings.push(`${pinned} task${pinned > 1 ? "s" : ""} without dependencies kept ${pinned > 1 ? "their" : "its"} start date as a "start no earlier than" constraint`);

  // ---- document ----
  const file: Record<string, unknown> = { project: { name: draft.name.trim() || "Imported plan", start: when(start) } };
  if (hoursPerDay !== 8) (file.project as Record<string, unknown>).hoursPerDay = hoursPerDay;
  const cal = draft.calendar;
  if (cal) {
    const standardWeek = cal.workdays.join() === "mon,tue,wed,thu,fri";
    const standardHours = JSON.stringify(cal.hours) === JSON.stringify(STANDARD_HOURS);
    if (!standardWeek || !standardHours || cal.holidays.length) {
      const c: Record<string, unknown> = {};
      if (!standardWeek) c.workdays = cal.workdays;
      if (!standardHours) c.hours = cal.hours.map(([a, b]) => `${hhmm(a)}-${hhmm(b)}`);
      if (cal.holidays.length) c.holidays = cal.holidays.map(([a, b]) => (a === b ? a : `${a}..${b}`));
      file.calendars = { standard: c };
    }
  }
  if (draft.resources.length) {
    file.resources = Object.fromEntries(
      draft.resources.map((r) => [resId.get(r.key)!, { name: r.name || r.key, ...(r.maxUnits !== undefined && Math.abs(r.maxUnits - 1) > 1e-6 && { max: `${Math.round(r.maxUnits * 100)}%` }) }]),
    );
  }
  file.tasks = out;

  const doc = new Document(file);
  doc.commentBefore = ` Imported from ${source} by SimpleGantt.\n Review with: sgantt check · sgantt show`;
  for (const key of ["resources"] as const) {
    const m = doc.get(key, true);
    if (isMap(m)) for (const pair of m.items) if (isMap(pair.value)) pair.value.flow = true;
  }
  const cals = doc.getIn(["calendars", "standard"], true);
  if (isMap(cals)) for (const pair of cals.items) if (isSeq(pair.value)) pair.value.flow = true;
  const seq = doc.get("tasks", true);
  if (isSeq(seq)) for (const item of seq.items) {
    if (!isMap(item)) continue;
    item.flow = true;
    const after = item.get("after", true);
    if (isSeq(after)) after.flow = true;
    const assign = item.get("assign", true);
    if (isSeq(assign)) assign.flow = true;
  }
  const text = doc.toString({ lineWidth: 0 });
  try {
    return { text, committed: validateText(text), warnings };
  } catch (e) {
    if (e instanceof EditError) throw new EditError(`imported plan is not valid: ${e.message}`, e.diagnostics);
    throw e;
  }
}

export { WEEK };

function dayRange(a: string, b: string): number[] {
  const from = parseDateTime(a);
  const to = parseDateTime(b);
  if (from === null || to === null) return [];
  const out: number[] = [];
  for (let d = dayOf(from); d <= dayOf(to); d++) out.push(d);
  return out;
}

/** Durations from date arithmetic land on odd minutes; snap to quarter days (or whole minutes below an hour). */
function roundMinutes(m: number, hoursPerDay: number): number {
  if (m < 60) return Math.max(1, Math.round(m));
  const quarter = (hoursPerDay * 60) / 4;
  return m >= quarter ? Math.max(quarter, Math.round(m / quarter) * quarter) : Math.round(m / 60) * 60;
}
