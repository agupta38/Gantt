import { isMap, isSeq, LineCounter, parseDocument, type Document } from "yaml";
import { z } from "zod";
import { Calendar, standardSpec, WEEKDAYS, type CalendarSpec, type DayHours } from "./calendar";
import { parseDep, parseDuration, type Units } from "./duration";
import type { Assignment, Constraint, ConstraintType, Dep, Project, Resource, Task } from "./model";
import { dayOf, isDateOnly, MIN_PER_DAY, parseDateTime, type Minute } from "./time";

export type Path = (string | number)[];

export interface Diagnostic {
  severity: "error" | "warning";
  path: Path;
  message: string;
  line?: number;
  col?: number;
}

export interface LoadResult {
  project?: Project;
  diagnostics: Diagnostic[];
}

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const id = z.union([z.string(), z.number()]).transform(String);

const RawTask = z.strictObject({
  id: id.refine((s) => ID.test(s), "ids use letters, digits, - and _ (and start with a letter or digit)"),
  name: z.string().min(1),
  parent: id.optional(),
  duration: z.union([z.string(), z.number()]).optional(),
  milestone: z.boolean().optional(),
  after: z.union([z.string(), z.array(z.string())]).optional(),
  constraint: z.string().optional(),
  deadline: z.string().optional(),
  manual: z.boolean().optional(),
  start: z.string().optional(),
  finish: z.string().optional(),
  progress: z.number().min(0).max(100).optional(),
  assign: z.array(z.string()).optional(),
  calendar: z.string().optional(),
  notes: z.string().optional(),
});

const RawFile = z.strictObject({
  project: z.strictObject({
    name: z.string().min(1),
    start: z.string(),
    calendar: z.string().optional(),
    hoursPerDay: z.number().positive().max(24).optional(),
    daysPerWeek: z.number().positive().max(7).optional(),
  }),
  calendars: z
    .record(
      z.string(),
      z.strictObject({
        workdays: z.array(z.enum(WEEKDAYS)).optional(),
        hours: z.array(z.string()).optional(),
        holidays: z.array(z.string()).optional(),
      }),
    )
    .nullish(),
  resources: z
    .record(
      z.string(),
      z.strictObject({
        name: z.string().optional(),
        max: z.union([z.string(), z.number()]).optional(),
        off: z.array(z.string()).optional(),
      }),
    )
    .nullish(),
  tasks: z.array(RawTask).nullish(),
});

type RawTaskT = z.infer<typeof RawTask>;

/** Parse and validate a `*.gantt.yaml` document. */
export function loadProject(text: string): LoadResult {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, prettyErrors: false });
  const diagnostics: Diagnostic[] = [];
  const at = (severity: Diagnostic["severity"], path: Path, message: string) =>
    diagnostics.push({ severity, path, message, ...locate(doc, lineCounter, path) });

  for (const e of doc.errors) {
    const pos = lineCounter.linePos(e.pos[0]);
    diagnostics.push({ severity: "error", path: [], message: e.message.split("\n")[0]!, line: pos.line, col: pos.col });
  }
  if (doc.errors.length) return { diagnostics };

  const parsed = RawFile.safeParse(doc.toJS() ?? {});
  if (!parsed.success) {
    for (const issue of parsed.error.issues) at("error", issue.path as Path, issueMessage(issue));
    return { diagnostics };
  }
  const raw = parsed.data;
  const units: Units = { hoursPerDay: raw.project.hoursPerDay ?? 8, daysPerWeek: raw.project.daysPerWeek ?? 5 };

  // Calendars
  const calendars = new Map<string, Calendar>([["standard", new Calendar(standardSpec())]]);
  for (const [name, c] of Object.entries(raw.calendars ?? {})) {
    const spec = calendarSpec(c, (p, m) => at("error", ["calendars", name, ...p], m));
    if (!spec) continue;
    try {
      calendars.set(name, new Calendar(spec));
    } catch (e) {
      at("error", ["calendars", name], (e as Error).message);
    }
  }
  const projectCalendar = raw.project.calendar ?? "standard";
  if (!calendars.has(projectCalendar)) at("error", ["project", "calendar"], unknown("calendar", projectCalendar, calendars.keys()));
  const cal = calendars.get(projectCalendar) ?? calendars.get("standard")!;

  const start = parseDateTime(raw.project.start);
  if (start === null) at("error", ["project", "start"], `invalid date "${raw.project.start}" (use YYYY-MM-DD or YYYY-MM-DDTHH:MM)`);

  // Resources
  const resources = new Map<string, Resource>();
  for (const [rid, r] of Object.entries(raw.resources ?? {})) {
    const maxUnits = r.max === undefined ? 1 : parseUnits(r.max);
    if (maxUnits === null) at("error", ["resources", rid, "max"], `invalid units "${r.max}" (use e.g. 100% or 0.5)`);
    const off = new Set<number>();
    (r.off ?? []).forEach((s, i) => {
      const days = parseDayRange(s);
      if (!days) at("error", ["resources", rid, "off", i], `invalid date or range "${s}" (use YYYY-MM-DD or YYYY-MM-DD..YYYY-MM-DD)`);
      else days.forEach((d) => off.add(d));
    });
    resources.set(rid, { id: rid, name: r.name ?? rid, maxUnits: maxUnits ?? 1, off });
  }

  // Tasks
  const rawTasks = raw.tasks ?? [];
  const ids = new Set<string>();
  rawTasks.forEach((t, i) => {
    if (ids.has(t.id)) at("error", ["tasks", i, "id"], `duplicate task id "${t.id}"`);
    ids.add(t.id);
  });
  const hasChildren = new Set(rawTasks.map((t) => t.parent).filter((p): p is string => !!p));

  const tasks: Task[] = rawTasks.map((t, i) =>
    buildTask(t, hasChildren.has(t.id), ids, units, calendars, cal, resources, (p, m, sev = "error") => at(sev, ["tasks", i, ...p], m)),
  );

  // Hierarchy: parents must exist and must not loop.
  const byId = new Map(tasks.map((t) => [t.id, t]));
  tasks.forEach((t, i) => {
    if (t.parent === undefined) return;
    const p = byId.get(t.parent);
    if (!p) return at("error", ["tasks", i, "parent"], unknown("task", t.parent, ids));
    if (p.kind === "milestone") return at("error", ["tasks", i, "parent"], `"${t.parent}" is a milestone and cannot have subtasks`);
    const seen = new Set([t.id]);
    for (let q: Task | undefined = p; q; q = q.parent ? byId.get(q.parent) : undefined) {
      if (seen.has(q.id)) return at("error", ["tasks", i, "parent"], `parent chain loops back to "${q.id}"`);
      seen.add(q.id);
    }
  });

  if (diagnostics.some((d) => d.severity === "error") || start === null) return { diagnostics };
  return {
    project: {
      name: raw.project.name,
      start: cal.nextWorking(start),
      calendar: projectCalendar,
      ...units,
      calendars,
      resources,
      tasks,
    },
    diagnostics,
  };
}

function buildTask(
  t: RawTaskT,
  isSummary: boolean,
  ids: ReadonlySet<string>,
  units: Units,
  calendars: ReadonlyMap<string, Calendar>,
  projectCal: Calendar,
  resources: ReadonlyMap<string, Resource>,
  report: (path: Path, message: string, severity?: Diagnostic["severity"]) => void,
): Task {
  if (t.calendar !== undefined && !calendars.has(t.calendar)) report(["calendar"], unknown("calendar", t.calendar, calendars.keys()));
  const cal = (t.calendar && calendars.get(t.calendar)) || projectCal;

  let kind: Task["kind"] = isSummary ? "summary" : t.milestone ? "milestone" : "task";
  let duration = { minutes: 0, elapsed: false };
  if (isSummary) {
    if (t.duration !== undefined) report(["duration"], "summary tasks take their dates from their subtasks; remove duration");
    if (t.milestone) report(["milestone"], "a task with subtasks cannot be a milestone");
  } else if (t.duration !== undefined) {
    const d = parseDuration(t.duration, units);
    if (!d) report(["duration"], `invalid duration "${t.duration}" (use e.g. 4h, 5d, 2w, 3ed)`);
    else if (t.milestone && d.minutes > 0) report(["duration"], "milestones have zero duration; remove duration or milestone");
    else {
      duration = d;
      if (d.minutes === 0) kind = "milestone";
    }
  } else if (!t.milestone && !t.manual) {
    report(["duration"], "no duration given; assuming 1d", "warning");
    duration = { minutes: units.hoursPerDay * 60, elapsed: false };
  }

  const after: Dep[] = [];
  const afterList = t.after === undefined ? [] : Array.isArray(t.after) ? t.after : t.after.split(",");
  afterList.forEach((ref, k) => {
    const path = Array.isArray(t.after) ? ["after", k] : ["after"];
    if (!ref.trim()) return;
    const dep = parseDep(ref, ids, units);
    if (!dep) return report(path, `invalid dependency "${ref.trim()}" (use e.g. api, api.SS, api+2d, api.FF-1d)`);
    if (!ids.has(dep.from)) return report(path, unknown("task", dep.from, ids));
    if (dep.from === t.id) return report(path, "a task cannot depend on itself");
    if (after.some((a) => a.from === dep.from)) return report(path, `duplicate dependency on "${dep.from}"`);
    after.push(dep);
  });

  const constraint = parseConstraint(t.constraint, cal, (m) => report(["constraint"], m));
  const deadline = t.deadline === undefined ? undefined : resolveDate(t.deadline, "finish", cal, (m) => report(["deadline"], m));

  let manual: Task["manual"];
  if (t.manual) {
    if (isSummary) report(["manual"], "summary tasks cannot be manually scheduled");
    const s = t.start === undefined ? undefined : resolveDate(t.start, "start", cal, (m) => report(["start"], m));
    let f = t.finish === undefined ? undefined : resolveDate(t.finish, "finish", cal, (m) => report(["finish"], m));
    if (s === undefined) report(["start"], "manual tasks need a start date");
    else {
      if (f === undefined) f = duration.elapsed ? s + duration.minutes : cal.add(s, duration.minutes);
      if (f < s) report(["finish"], "finish is before start");
      else {
        manual = { start: s, finish: f };
        duration = { minutes: duration.elapsed ? f - s : cal.workBetween(s, f), elapsed: duration.elapsed };
        if (duration.minutes === 0 && !isSummary) kind = "milestone";
      }
    }
  } else if (t.start !== undefined || t.finish !== undefined) {
    report([t.start !== undefined ? "start" : "finish"], "start/finish are only for manual tasks; use `constraint: SNET <date>` or `after:` to position a task");
  }

  const assign: Assignment[] = [];
  (t.assign ?? []).forEach((a, k) => {
    const [rid, u] = a.split("@").map((s) => s.trim());
    const units = u === undefined ? 1 : parseUnits(u);
    if (!rid || units === null) return report(["assign", k], `invalid assignment "${a}" (use e.g. alice or bob@50%)`);
    if (!resources.has(rid)) return report(["assign", k], unknown("resource", rid, resources.keys()));
    assign.push({ resource: rid, units });
  });

  return {
    id: t.id,
    name: t.name,
    ...(t.parent !== undefined && { parent: t.parent }),
    kind,
    duration,
    after,
    constraint,
    ...(deadline !== undefined && { deadline }),
    ...(manual && { manual }),
    progress: t.progress ?? 0,
    assign,
    ...(t.calendar !== undefined && { calendar: t.calendar }),
    ...(t.notes !== undefined && { notes: t.notes }),
  };
}

const START_CONSTRAINTS = new Set<ConstraintType>(["SNET", "SNLT", "MSO"]);
const DATED = new Set<ConstraintType>(["SNET", "SNLT", "FNET", "FNLT", "MSO", "MFO"]);

function parseConstraint(s: string | undefined, cal: Calendar, report: (m: string) => void): Constraint {
  if (s === undefined) return { type: "ASAP" };
  const [typeRaw, date, ...rest] = s.trim().split(/\s+/);
  const type = typeRaw?.toUpperCase() as ConstraintType;
  if (type === "ASAP" || type === "ALAP") {
    if (date) report(`${type} takes no date`);
    return { type };
  }
  if (!DATED.has(type) || !date || rest.length) {
    report(`invalid constraint "${s}" (use ASAP, ALAP, or one of SNET SNLT FNET FNLT MSO MFO followed by a date)`);
    return { type: "ASAP" };
  }
  const t = resolveDate(date, START_CONSTRAINTS.has(type) ? "start" : "finish", cal, report);
  return t === undefined ? { type: "ASAP" } : { type, date: t };
}

/** A date-only value means the start of that day's work, or the end of it for finish-type dates. */
function resolveDate(s: string, as: "start" | "finish", cal: Calendar, report: (m: string) => void): Minute | undefined {
  const t = parseDateTime(s);
  if (t === null) {
    report(`invalid date "${s}" (use YYYY-MM-DD or YYYY-MM-DDTHH:MM)`);
    return undefined;
  }
  if (!isDateOnly(s)) return t;
  return as === "start" ? cal.nextWorking(t) : cal.prevWorking(t + MIN_PER_DAY);
}

function calendarSpec(
  c: { workdays?: (typeof WEEKDAYS)[number][]; hours?: string[]; holidays?: string[] },
  report: (path: Path, m: string) => void,
): CalendarSpec | null {
  const base = standardSpec();
  let hours: DayHours = base.week[1]!;
  if (c.hours) {
    const parsed: [number, number][] = [];
    c.hours.forEach((h, i) => {
      const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(h.trim());
      const a = m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
      const b = m ? Number(m[3]) * 60 + Number(m[4]) : NaN;
      if (!m || !(a < b) || b > MIN_PER_DAY) return report(["hours", i], `invalid hours "${h}" (use e.g. 09:00-13:00)`);
      parsed.push([a, b]);
    });
    parsed.sort((x, y) => x[0] - y[0]);
    for (let i = 1; i < parsed.length; i++)
      if (parsed[i]![0] < parsed[i - 1]![1]) {
        report(["hours"], "working hours overlap");
        return null;
      }
    hours = parsed;
  }
  const workdays = new Set(c.workdays ?? ["mon", "tue", "wed", "thu", "fri"]);
  const holidays = new Set<number>();
  (c.holidays ?? []).forEach((s, i) => {
    const days = parseDayRange(s);
    if (!days) report(["holidays", i], `invalid date or range "${s}" (use YYYY-MM-DD or YYYY-MM-DD..YYYY-MM-DD)`);
    else days.forEach((d) => holidays.add(d));
  });
  return { week: WEEKDAYS.map((d) => (workdays.has(d) ? hours : [])), holidays };
}

function parseDayRange(s: string): number[] | null {
  const [a, b] = s.split("..").map((x) => x.trim());
  const from = a ? parseDateTime(a) : null;
  const to = b === undefined ? from : parseDateTime(b);
  if (from === null || to === null || !isDateOnly(a!) || to < from) return null;
  const days: number[] = [];
  for (let d = dayOf(from); d <= dayOf(to); d++) days.push(d);
  return days;
}

function parseUnits(v: string | number): number | null {
  if (typeof v === "number") return v > 0 ? v : null;
  const m = /^(\d+(?:\.\d+)?)\s*(%?)$/.exec(v.trim());
  if (!m) return null;
  const n = m[2] ? Number(m[1]) / 100 : Number(m[1]);
  return n > 0 ? n : null;
}

function unknown(what: string, name: string, known: Iterable<string>): string {
  const best = closest(name, known);
  return `unknown ${what} "${name}"${best ? ` — did you mean "${best}"?` : ""}`;
}

export function closest(name: string, candidates: Iterable<string>): string | undefined {
  let best: string | undefined;
  let bestD = Math.max(2, Math.floor(name.length / 3)) + 1;
  for (const c of candidates) {
    const d = levenshtein(name.toLowerCase(), c.toLowerCase());
    if (d < bestD) (best = c), (bestD = d);
  }
  return best;
}

function levenshtein(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length]!;
}

function issueMessage(issue: z.core.$ZodIssue): string {
  if (issue.code === "unrecognized_keys") return `unknown field${issue.keys.length > 1 ? "s" : ""}: ${issue.keys.join(", ")}`;
  return issue.message;
}

function locate(doc: Document, lc: LineCounter, path: Path): { line?: number; col?: number } {
  // Walk down as far as the path exists, so errors on missing keys point at their parent.
  for (let n = path.length; n >= 0; n--) {
    const node = n === 0 ? doc.contents : doc.getIn(path.slice(0, n), true);
    const range = node && (isMap(node) || isSeq(node) || typeof node === "object") ? (node as { range?: [number, number, number] }).range : undefined;
    if (range) {
      const pos = lc.linePos(range[0]);
      return { line: pos.line, col: pos.col };
    }
  }
  return {};
}
