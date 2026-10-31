import { XMLParser } from "fast-xml-parser";
import type { Calendar } from "../calendar";
import type { Committed } from "../edit";
import type { ConstraintType, DepType, Lag, Task } from "../model";
import { formatDateTime, MIN_PER_DAY, parseDateTime, type Minute } from "../time";
import { draftToYaml, WEEK, type Draft, type DraftCalendar, type DraftLag, type DraftTask, type Existing, type ImportResult } from "./draft";

/*
 * Microsoft Project XML (MSPDI). MS Project 2002+ opens it; Smartsheet, Primavera P6, ProjectLibre, GanttProject and
 * every MPXJ-based tool import it. Element order follows Microsoft's schema (MS Project is strict about it).
 * Codes verified against files saved by MS Project 2019 and MPXJ's writer:
 *   PredecessorLink/Type 0=FF 1=FS 2=SF 3=SS · LinkLag in tenths of a minute (percent lags: the percentage)
 *   Duration/Lag formats 3=m 5=h 7=d 9=w 11=mo 19=% (+1 = elapsed; +32 = estimated "?")
 *   ConstraintType 0=ASAP 1=ALAP 2=MSO 3=MFO 4=SNET 5=SNLT 6=FNET 7=FNLT
 */

const LINK_CODE: Record<DepType, number> = { FF: 0, FS: 1, SF: 2, SS: 3 };
const LINK_TYPE: DepType[] = ["FF", "FS", "SF", "SS"];
const CONSTRAINT_CODE: Record<ConstraintType, number> = { ASAP: 0, ALAP: 1, MSO: 2, MFO: 3, SNET: 4, SNLT: 5, FNET: 6, FNLT: 7 };
const CONSTRAINT_TYPE: ConstraintType[] = ["ASAP", "ALAP", "MSO", "MFO", "SNET", "SNLT", "FNET", "FNLT", "MSO", "MFO"];

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
const dt = (t: Minute) => `${formatDateTime(t)}:00`;
/** MS Project only parses xsd:durations written in hours. */
const dur = (minutes: number) => {
  const m = Math.max(0, Math.round(minutes));
  return `PT${Math.floor(m / 60)}H${m % 60}M0S`;
};
const hms = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}:00`;

class Xml {
  private out: string[] = [];
  private depth = 0;
  open(tag: string) {
    this.out.push(`${"\t".repeat(this.depth++)}<${tag}>`);
    return this;
  }
  close(tag: string) {
    this.out.push(`${"\t".repeat(--this.depth)}</${tag}>`);
    return this;
  }
  el(tag: string, v: string | number | boolean | undefined | null) {
    if (v === undefined || v === null) return this;
    const s = typeof v === "boolean" ? (v ? "1" : "0") : typeof v === "number" ? String(v) : esc(v);
    this.out.push(`${"\t".repeat(this.depth)}<${tag}>${s}</${tag}>`);
    return this;
  }
  toString() {
    return this.out.join("\n") + "\n";
  }
}

function durationFormat(minutes: number, elapsed: boolean, perDay: number): number {
  if (elapsed) return minutes % MIN_PER_DAY === 0 ? 8 : 6;
  return minutes % perDay === 0 ? 7 : 5;
}

/** Contiguous runs of holidays: [[firstDay, lastDay], …]. */
function holidayRuns(cal: Calendar): [number, number][] {
  const days = [...cal.spec.holidays].sort((a, b) => a - b);
  const runs: [number, number][] = [];
  for (const d of days) {
    const last = runs.at(-1);
    if (last && d === last[1] + 1) last[1] = d;
    else runs.push([d, d]);
  }
  return runs;
}

function writeCalendar(x: Xml, uid: number, name: string, cal: Calendar | null, base: number | null, extraOff: [number, number][] = []) {
  x.open("Calendar").el("UID", uid).el("Name", name).el("IsBaseCalendar", base === null).el("IsBaselineCalendar", false).el("BaseCalendarUID", base ?? -1);
  const runs = cal ? holidayRuns(cal) : extraOff;
  const hasWeekDays = !!cal || runs.length > 0;
  if (hasWeekDays) x.open("WeekDays");
  if (cal)
    cal.spec.week.forEach((hours, i) => {
      x.open("WeekDay").el("DayType", i + 1).el("DayWorking", hours.length > 0);
      if (hours.length) {
        x.open("WorkingTimes");
        for (const [a, b] of hours) x.open("WorkingTime").el("FromTime", hms(a)).el("ToTime", hms(b === MIN_PER_DAY ? b - 1 : b)).close("WorkingTime");
        x.close("WorkingTimes");
      }
      x.close("WeekDay");
    });
  // Pre-2007 exception format: still read by everything, and some tools only read this one.
  for (const [a, b] of runs)
    x.open("WeekDay").el("DayType", 0).el("DayWorking", false).open("TimePeriod").el("FromDate", dt(a * MIN_PER_DAY)).el("ToDate", dt(b * MIN_PER_DAY + 1439)).close("TimePeriod").close("WeekDay");
  if (hasWeekDays) x.close("WeekDays");
  if (runs.length) {
    x.open("Exceptions");
    for (const [a, b] of runs)
      x.open("Exception")
        .el("EnteredByOccurrences", false)
        .open("TimePeriod").el("FromDate", dt(a * MIN_PER_DAY)).el("ToDate", dt(b * MIN_PER_DAY + 1439)).close("TimePeriod")
        .el("Occurrences", 1).el("Name", "Non-working").el("Type", 1).el("DayWorking", false)
        .close("Exception");
    x.close("Exceptions");
  }
  x.close("Calendar");
}

function lagOf(lag: Lag, perDay: number): { linkLag: number; format: number } {
  if (lag.kind === "percent") return { linkLag: Math.round(lag.value), format: 19 };
  const m = lag.minutes;
  if (lag.kind === "elapsed") return { linkLag: m * 10, format: m % MIN_PER_DAY === 0 ? 8 : 6 };
  return { linkLag: m * 10, format: m % perDay === 0 ? 7 : 5 };
}

export function exportMspdi(c: Committed): string {
  const { project, schedule } = c;
  const perDay = project.hoursPerDay * 60;
  const calNames = [project.calendar, ...[...project.calendars.keys()].filter((n) => n !== project.calendar)];
  const calUid = new Map(calNames.map((n, i) => [n, i + 1]));
  const projectCal = project.calendars.get(project.calendar)!;
  const firstDay = projectCal.spec.week.find((h) => h.length) ?? [[480, 1020]];

  const resources = [...project.resources.values()];
  const resUid = new Map(resources.map((r, i) => [r.id, i + 1]));
  const taskUid = new Map(project.tasks.map((t, i) => [t.id, i + 1]));

  // Outline numbers (1, 1.1, 1.2, 2 …) in file order.
  const outline = new Map<string, { level: number; number: string }>();
  const counters = new Map<string | undefined, number>();
  for (const t of project.tasks) {
    const n = (counters.get(t.parent) ?? 0) + 1;
    counters.set(t.parent, n);
    const parent = t.parent ? outline.get(t.parent)! : null;
    outline.set(t.id, { level: parent ? parent.level + 1 : 1, number: parent ? `${parent.number}.${n}` : String(n) });
  }

  const x = new Xml();
  x.open('Project xmlns="http://schemas.microsoft.com/project"');
  x.el("SaveVersion", 14)
    .el("Name", `${project.name}.xml`)
    .el("Title", project.name)
    .el("CreationDate", dt(project.start))
    .el("ScheduleFromStart", true)
    .el("StartDate", dt(schedule.start))
    .el("FinishDate", dt(schedule.finish))
    .el("CalendarUID", 1)
    .el("DefaultStartTime", hms(firstDay[0]![0]))
    .el("DefaultFinishTime", hms(firstDay.at(-1)![1]))
    .el("MinutesPerDay", perDay)
    .el("MinutesPerWeek", perDay * project.daysPerWeek)
    .el("DaysPerMonth", 20)
    .el("DefaultTaskType", 1)
    .el("DurationFormat", 7)
    .el("WorkFormat", 2)
    .el("HonorConstraints", false)
    .el("NewTasksEffortDriven", false)
    .el("WeekStartDay", 1)
    .el("NewTasksAreManual", false);

  x.open("Calendars");
  for (const name of calNames) writeCalendar(x, calUid.get(name)!, name === "standard" ? "Standard" : name, project.calendars.get(name)!, null);
  // Resource calendars carry each person's days off.
  resources.forEach((r, i) => {
    const days = [...r.off].sort((a, b) => a - b);
    const runs: [number, number][] = [];
    for (const d of days) {
      const last = runs.at(-1);
      if (last && d === last[1] + 1) last[1] = d;
      else runs.push([d, d]);
    }
    writeCalendar(x, calNames.length + i + 1, r.name, null, 1, runs);
  });
  x.close("Calendars");

  x.open("Tasks");
  // UID 0 is the project summary task, as MS Project writes it.
  x.open("Task").el("UID", 0).el("ID", 0).el("Name", project.name).el("Active", true).el("Manual", false).el("Type", 1).el("IsNull", false)
    .el("WBS", "0").el("OutlineNumber", "0").el("OutlineLevel", 0).el("Priority", 500)
    .el("Start", dt(schedule.start)).el("Finish", dt(schedule.finish)).el("Duration", dur(projectCal.workBetween(schedule.start, schedule.finish))).el("DurationFormat", 7)
    .el("Milestone", false).el("Summary", true).el("PercentComplete", 0).el("ActualDuration", dur(0)).el("RemainingDuration", dur(projectCal.workBetween(schedule.start, schedule.finish))).el("ConstraintType", 0).el("CalendarUID", -1)
    .close("Task");
  project.tasks.forEach((t: Task, i) => {
    const s = schedule.tasks.get(t.id)!;
    const o = outline.get(t.id)!;
    const summary = t.kind === "summary";
    const minutes = summary ? s.duration : t.kind === "milestone" ? 0 : t.duration.minutes;
    x.open("Task")
      .el("UID", taskUid.get(t.id)!)
      .el("ID", i + 1)
      .el("Name", t.name)
      .el("Active", true)
      .el("Manual", !!t.manual)
      .el("Type", 1) // fixed duration: our durations don't change with assignments
      .el("IsNull", false)
      .el("WBS", o.number)
      .el("OutlineNumber", o.number)
      .el("OutlineLevel", o.level)
      .el("Priority", 500)
      .el("Start", dt(s.start))
      .el("Finish", dt(s.finish))
      .el("Duration", dur(minutes))
      .el("DurationFormat", durationFormat(minutes, t.duration.elapsed, perDay))
      .el("EffortDriven", false)
      .el("Milestone", t.kind === "milestone")
      .el("Summary", summary)
      .el("Critical", s.critical)
      .el("PercentComplete", s.progress);
    // Progress as MS Project stores it: actual start/finish plus actual and remaining duration.
    if (s.progress > 0) x.el("ActualStart", dt(s.start));
    if (s.progress >= 100) x.el("ActualFinish", dt(s.finish));
    const actual = Math.round((minutes * s.progress) / 100);
    x.el("ActualDuration", dur(actual)).el("RemainingDuration", dur(minutes - actual))
      .el("ConstraintType", CONSTRAINT_CODE[t.constraint.type])
      .el("CalendarUID", t.calendar ? calUid.get(t.calendar)! : -1);
    if (t.constraint.date !== undefined) x.el("ConstraintDate", dt(t.constraint.date));
    if (t.deadline !== undefined) x.el("Deadline", dt(t.deadline));
    if (t.notes) x.el("Notes", t.notes);
    for (const d of t.after) {
      const { linkLag, format } = lagOf(d.lag, perDay);
      x.open("PredecessorLink").el("PredecessorUID", taskUid.get(d.from)!).el("Type", LINK_CODE[d.type]).el("CrossProject", false).el("LinkLag", linkLag).el("LagFormat", format).close("PredecessorLink");
    }
    x.close("Task");
  });
  x.close("Tasks");

  x.open("Resources");
  resources.forEach((r, i) => {
    x.open("Resource").el("UID", i + 1).el("ID", i + 1).el("Name", r.name).el("Type", 1).el("IsNull", false)
      .el("Initials", r.name.split(/\s+/).map((w) => w[0]).join("").slice(0, 3).toUpperCase())
      .el("MaxUnits", r.maxUnits.toFixed(2)).el("CalendarUID", calNames.length + i + 1)
      .close("Resource");
  });
  x.close("Resources");

  x.open("Assignments");
  let uid = 1;
  for (const t of project.tasks) {
    if (t.kind !== "task") continue;
    const s = schedule.tasks.get(t.id)!;
    for (const a of t.assign)
      x.open("Assignment").el("UID", uid++).el("TaskUID", taskUid.get(t.id)!).el("ResourceUID", resUid.get(a.resource)!)
        .el("PercentWorkComplete", s.progress).el("Finish", dt(s.finish)).el("Start", dt(s.start)).el("Units", a.units.toFixed(2)).el("Work", dur(s.duration * a.units))
        .close("Assignment");
  }
  x.close("Assignments");
  x.close("Project");
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + x.toString();
}

// ---------------- import ----------------

type X = Record<string, unknown>;
const arr = <T = X>(v: unknown): T[] => (v === undefined || v === null || v === "" ? [] : Array.isArray(v) ? (v as T[]) : [v as T]);
const str = (v: unknown) => (v === undefined || v === null ? "" : String(v).trim());
const num = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : Number(v));
const bool = (v: unknown) => v === 1 || v === "1" || v === true || v === "true";
const when = (v: unknown): Minute | undefined => {
  const s = str(v);
  if (!s) return undefined;
  const t = parseDateTime(s.slice(0, 16));
  return t === null ? undefined : t;
};
const minutesOf = (v: unknown): number | undefined => {
  const m = /^-?P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(str(v));
  if (!m) return undefined;
  return Math.round(Number(m[3] ?? 0) * 1440 + Number(m[4] ?? 0) * 60 + Number(m[5] ?? 0) + Number(m[6] ?? 0) / 60);
};
/** Formats 4,6,8,10,12,20 are elapsed; +32 marks estimated values. */
const isElapsed = (fmt: number | undefined) => fmt !== undefined && [4, 6, 8, 10, 12, 20].includes(fmt >= 35 ? fmt - 32 : fmt);
const isPercent = (fmt: number | undefined) => fmt !== undefined && [19, 20].includes(fmt >= 35 ? fmt - 32 : fmt);

export function looksLikeMspdi(text: string): boolean {
  return /<Project[\s>][\s\S]{0,400}schemas\.microsoft\.com\/project/.test(text.slice(0, 2000)) || /<Project[\s>][\s\S]*<Tasks>/.test(text.slice(0, 200000));
}

export function importMspdi(xml: string, source: string, existing?: Existing): ImportResult {
  const parser = new XMLParser({
    ignoreAttributes: true,
    parseTagValue: false,
    trimValues: true,
    isArray: (name) => ["Task", "PredecessorLink", "Resource", "Assignment", "Calendar", "WeekDay", "WorkingTime", "Exception"].includes(name),
  });
  const doc = parser.parse(xml) as { Project?: X };
  const p = doc.Project;
  if (!p) throw new Error(`${source} is not a Microsoft Project XML file (no <Project> element)`);
  const warnings: string[] = [];
  const perDay = num(p.MinutesPerDay) ?? 480;

  // Calendar: the project's base calendar → one working week + holidays.
  const cals = arr((p.Calendars as X | undefined)?.Calendar);
  const calByUid = new Map(cals.map((c) => [str(c.UID), c]));
  let calendar: DraftCalendar | undefined;
  const projectCal = calByUid.get(str(p.CalendarUID)) ?? cals.find((c) => bool(c.IsBaseCalendar));
  if (projectCal) calendar = readCalendar(projectCal, calByUid, warnings);

  // Tasks
  const tasks: DraftTask[] = [];
  const stack: { level: number; key: string }[] = [];
  const rawTasks = arr((p.Tasks as X | undefined)?.Task).filter((t) => !bool(t.IsNull) && str(t.Name) && num(t.OutlineLevel) !== 0 && str(t.UID) !== "0");
  const keys = new Set(rawTasks.map((t) => str(t.UID)));
  let external = 0;
  for (const t of rawTasks) {
    const key = str(t.UID);
    const level = num(t.OutlineLevel) ?? 1;
    while (stack.length && stack.at(-1)!.level >= level) stack.pop();
    const parentKey = stack.at(-1)?.key;
    stack.push({ level, key });

    const fmt = num(t.DurationFormat);
    const elapsed = isElapsed(fmt);
    const deps: DraftTask["deps"] = [];
    for (const l of arr(t.PredecessorLink)) {
      const from = str(l.PredecessorUID);
      if (bool(l.CrossProject) || !keys.has(from)) {
        external++;
        continue;
      }
      const lagFmt = num(l.LagFormat);
      const raw = num(l.LinkLag) ?? 0;
      const lag: DraftLag = isPercent(lagFmt) ? { kind: "percent", value: raw } : { kind: isElapsed(lagFmt) ? "elapsed" : "work", value: Math.round(raw / 10) };
      deps.push({ fromKey: from, type: LINK_TYPE[num(l.Type) ?? 1] ?? "FS", lag });
    }
    const ct = CONSTRAINT_TYPE[num(t.ConstraintType) ?? 0] ?? "ASAP";
    const cdate = when(t.ConstraintDate);
    tasks.push({
      key,
      name: str(t.Name),
      parentKey,
      milestone: bool(t.Milestone),
      duration: bool(t.Milestone) ? 0 : minutesOf(t.Duration),
      elapsed,
      start: when(t.Start),
      finish: when(t.Finish),
      // Manually scheduled tasks keep their dates; auto-scheduled ones are rescheduled from links/constraints.
      manual: bool(t.Manual) && !bool(t.Summary),
      deps,
      constraint: ct === "ASAP" || ct === "ALAP" || cdate !== undefined ? { type: ct, ...(ct !== "ASAP" && ct !== "ALAP" && { date: cdate }) } : undefined,
      deadline: when(t.Deadline),
      progress: num(t.PercentComplete),
      assign: [],
      notes: str(t.Notes) || undefined,
    });
  }
  if (external) warnings.push(`${external} link${external > 1 ? "s" : ""} to other projects or missing tasks skipped`);

  // Resources and assignments
  const resources = arr((p.Resources as X | undefined)?.Resource)
    .filter((r) => str(r.UID) !== "0" && !bool(r.IsNull) && str(r.Name))
    .filter((r) => {
      const type = num(r.Type) ?? 1;
      if (type !== 1) warnings.push(`resource "${str(r.Name)}" is a ${type === 0 ? "material" : "cost"} resource; skipped`);
      return type === 1;
    })
    .map((r) => ({ key: str(r.UID), name: str(r.Name), maxUnits: num(r.MaxUnits) }));
  const resKeys = new Set(resources.map((r) => r.key));
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  for (const a of arr((p.Assignments as X | undefined)?.Assignment)) {
    const t = byKey.get(str(a.TaskUID));
    const r = str(a.ResourceUID);
    if (t && resKeys.has(r)) t.assign.push({ resourceKey: r, units: num(a.Units) ?? 1 });
  }

  const draft: Draft = {
    name: str(p.Title) || str(p.Name).replace(/\.(xml|mpp)$/i, "") || source.replace(/\.[^.]+$/, ""),
    start: when(p.StartDate),
    hoursPerDay: perDay / 60,
    calendar,
    resources,
    tasks,
  };
  return draftToYaml(draft, source, warnings, existing);
}

function readCalendar(c: X, byUid: Map<string, X>, warnings: string[]): DraftCalendar {
  const base = str(c.BaseCalendarUID);
  const parent = base && base !== "-1" && byUid.get(base) !== c ? byUid.get(base) : undefined;
  const fromParent = parent ? readCalendar(parent, byUid, []) : undefined;
  const days = arr((c.WeekDays as X | undefined)?.WeekDay);
  const week = new Map<number, [number, number][] | null>();
  const holidays: [string, string][] = [...(fromParent?.holidays ?? [])];
  const time = (s: string) => {
    const [h, m] = s.split(":").map(Number);
    return (h ?? 0) * 60 + (m ?? 0);
  };
  const periods = (d: X) =>
    arr((d.WorkingTimes as X | undefined)?.WorkingTime).map((w) => {
      const a = time(str(w.FromTime));
      let b = time(str(w.ToTime));
      if (b === 0 || b === 1439) b = MIN_PER_DAY; // 00:00 / 23:59 as end of day
      return [a, b] as [number, number];
    });
  const addOff = (tp: X | undefined, working: boolean) => {
    if (!tp || working) return;
    const a = str(tp.FromDate).slice(0, 10);
    const b = str(tp.ToDate).slice(0, 10);
    if (a && b) holidays.push([a, b]);
  };
  for (const d of days) {
    const type = num(d.DayType) ?? 0;
    if (type === 0) addOff(d.TimePeriod as X, bool(d.DayWorking));
    else week.set(type, bool(d.DayWorking) ? periods(d) : null);
  }
  for (const e of arr((c.Exceptions as X | undefined)?.Exception)) {
    if (bool(e.EnteredByOccurrences) || (num(e.Type) ?? 1) !== 1) {
      warnings.push(`recurring calendar exception "${str(e.Name)}" skipped`);
      continue;
    }
    addOff(e.TimePeriod as X, bool(e.DayWorking));
  }
  // Day types 1..7 = Sunday..Saturday; missing days inherit from the base calendar (or the standard week).
  const workdays: DraftCalendar["workdays"] = [];
  const hourSets: string[] = [];
  let hours: [number, number][] | undefined;
  WEEK.forEach((name, i) => {
    const own = week.get(i + 1);
    const inherited = fromParent ? (fromParent.workdays.includes(name) ? fromParent.hours : null) : i >= 1 && i <= 5 ? [[480, 720], [780, 1020]] as [number, number][] : null;
    const h = own === undefined ? inherited : own;
    if (h && h.length) {
      workdays.push(name);
      hourSets.push(JSON.stringify(h));
      hours ??= h;
    }
  });
  if (new Set(hourSets).size > 1) warnings.push("working hours differ between weekdays; using one set of hours for every working day");
  // Dedupe exceptions written in both formats.
  const unique = [...new Map(holidays.map((h) => [h.join(), h])).values()].sort((a, b) => a[0].localeCompare(b[0]));
  return { workdays, hours: hours ?? [[480, 720], [780, 1020]], holidays: unique };
}
