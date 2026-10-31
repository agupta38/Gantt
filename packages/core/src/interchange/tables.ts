import { formatDep, formatDuration } from "../duration";
import type { Committed } from "../edit";
import type { Dep, Task } from "../model";
import { formatDate, MIN_PER_DAY, type Minute } from "../time";
import { minuteToDate, type Cell } from "./table";

/** Everything the table exporters need about one task, in file order. */
export interface RowInfo {
  t: Task;
  row: number; // 1-based position
  wbs: string;
  depth: number; // 0 = top level
  start: Minute;
  finish: Minute;
  /** Last working day, as a date at midnight (finish 17:00 → that day; finish 00:00 → the day before). */
  lastDay: Minute;
  progress: number;
}

export function rowInfo(c: Committed): RowInfo[] {
  const wbs = new Map<string, string>();
  const depth = new Map<string, number>();
  const count = new Map<string | undefined, number>();
  return c.project.tasks.map((t, i) => {
    const n = (count.get(t.parent) ?? 0) + 1;
    count.set(t.parent, n);
    wbs.set(t.id, t.parent ? `${wbs.get(t.parent)}.${n}` : String(n));
    depth.set(t.id, t.parent ? depth.get(t.parent)! + 1 : 0);
    const s = c.schedule.tasks.get(t.id)!;
    const endDay = Math.floor((s.finish - (t.kind === "milestone" ? 0 : 1)) / MIN_PER_DAY) * MIN_PER_DAY;
    return { t, row: i + 1, wbs: wbs.get(t.id)!, depth: depth.get(t.id)!, start: s.start, finish: s.finish, lastDay: Math.max(endDay, Math.floor(s.start / MIN_PER_DAY) * MIN_PER_DAY), progress: s.progress };
  });
}

const day = (t: Minute) => formatDate(t);
const kind = (t: Task) => (t.kind === "summary" ? "Summary" : t.kind === "milestone" ? "Milestone" : "Task");

/** MS Project / Smartsheet style: "3", "3SS+2d", "5FF-1d". */
function rowDep(d: Dep, rowOf: Map<string, number | string>, c: Committed): string {
  const ref = formatDep(d, c.project); // e.g. api.SS+2d
  const lag = ref.slice(d.from.length).replace(/^\.(FS|SS|FF|SF)/, "");
  return `${rowOf.get(d.from)}${d.type === "FS" && !lag ? "" : d.type}${lag}`;
}

export interface TableExport {
  header: string[];
  rows: Cell[][];
  warnings: string[];
}

// ---------- generic (CSV / XLSX): round-trips through our importer, opens anywhere ----------

export function genericTable(c: Committed, dates: "text" | "date"): TableExport {
  const info = rowInfo(c);
  const rowOf = new Map(info.map((r) => [r.t.id, r.row]));
  const d = (t: Minute) => (dates === "date" ? minuteToDate(t) : day(t));
  return {
    header: ["Row", "ID", "WBS", "Name", "Type", "Parent", "Start", "Finish", "Duration", "Predecessors", "Depends On", "Percent Complete", "Resources", "Constraint", "Deadline", "Notes"],
    rows: info.map((r) => [
      r.row,
      r.t.id,
      r.wbs,
      r.t.name,
      kind(r.t),
      r.t.parent ?? "",
      d(Math.floor(r.start / MIN_PER_DAY) * MIN_PER_DAY),
      d(r.lastDay),
      r.t.kind === "summary" ? formatDuration({ minutes: c.schedule.tasks.get(r.t.id)!.duration, elapsed: false }, c.project) : r.t.kind === "milestone" ? "0d" : formatDuration(r.t.duration, c.project),
      r.t.after.map((x) => rowDep(x, rowOf, c)).join(", "),
      r.t.after.map((x) => formatDep(x, c.project)).join(", "),
      r.progress,
      r.t.assign.map((a) => c.project.resources.get(a.resource)!.name + (a.units !== 1 ? ` [${Math.round(a.units * 100)}%]` : "")).join(", "),
      r.t.constraint.type === "ASAP" ? "" : r.t.constraint.date === undefined ? r.t.constraint.type : `${r.t.constraint.type} ${day(r.t.constraint.date)}`,
      r.t.deadline === undefined ? "" : d(Math.floor(r.t.deadline / MIN_PER_DAY) * MIN_PER_DAY),
      r.t.notes ?? "",
    ]),
    warnings: calendarWarning(c),
  };
}

/** Spreadsheets carry dates, not calendars: say so when the plan relies on one. */
export function calendarWarning(c: Committed): string[] {
  const cal = c.project.calendars.get(c.project.calendar)!;
  const std = [[480, 720], [780, 1020]];
  const custom = cal.spec.holidays.size > 0 || cal.spec.week.some((h, i) => (i === 0 || i === 6 ? h.length > 0 : JSON.stringify(h) !== JSON.stringify(std)));
  return custom ? ["holidays and working hours aren't part of a spreadsheet; use Microsoft Project XML to keep them (or import back into this plan, which keeps its calendar)"] : [];
}

// ---------- Jira (CSV importer: Work item ID + Parent for hierarchy, a "Blocks" column per link) ----------

export function jiraTable(c: Committed): TableExport {
  const info = rowInfo(c);
  const warnings: string[] = [];
  const byId = new Map(info.map((r) => [r.t.id, r]));
  // Jira's hierarchy is Epic > Task > Sub-task. Deeper plans are flattened onto the level-2 ancestor.
  const ancestorAt = (r: RowInfo, depth: number): RowInfo => {
    let cur = r;
    while (cur.depth > depth) cur = byId.get(cur.t.parent!)!;
    return cur;
  };
  let flattened = 0;
  const typeOf = (r: RowInfo) => {
    if (r.depth === 0) return r.t.kind === "summary" ? "Epic" : "Task";
    if (r.depth === 1) return ancestorAt(r, 0).t.kind === "summary" ? "Task" : "Sub-task";
    return "Sub-task";
  };
  const parentOf = (r: RowInfo) => {
    if (r.depth === 0) return "";
    if (r.depth >= 2) {
      if (r.depth > 2 || r.t.kind === "summary") flattened++;
      return ancestorAt(r, 1).row;
    }
    return ancestorAt(r, 0).row;
  };
  // Outward link: this item blocks each successor.
  const blocks = new Map<string, string[]>();
  let lossy = 0;
  for (const r of info)
    for (const d of r.t.after) {
      (blocks.get(d.from) ?? blocks.set(d.from, []).get(d.from)!).push(r.t.id);
      if (d.type !== "FS" || (d.lag.kind === "percent" ? d.lag.value : d.lag.minutes) !== 0) lossy++;
    }
  const maxBlocks = Math.max(0, ...[...blocks.values()].map((b) => b.length));
  const rows = info.map((r) => {
    const out = blocks.get(r.t.id) ?? [];
    return [
      r.row,
      parentOf(r),
      r.t.name,
      typeOf(r),
      r.progress >= 100 ? "Done" : r.progress > 0 ? "In Progress" : "To Do",
      day(r.start),
      day(r.lastDay),
      r.t.notes ?? "",
      r.t.kind === "milestone" ? "milestone" : "",
      ...Array.from({ length: maxBlocks }, (_, i) => (out[i] ? byId.get(out[i]!)!.row : "")),
    ] as Cell[];
  });
  if (flattened) warnings.push(`${flattened} item${flattened > 1 ? "s" : ""} nested deeper than Jira's Epic › Task › Sub-task hierarchy were attached to their level-2 ancestor`);
  if (lossy) warnings.push(`${lossy} link${lossy > 1 ? "s have" : " has"} a type or lag Jira can't store; exported as plain "blocks" links`);
  warnings.push('In Jira\'s CSV importer, map "Work item ID" and "Parent", map each "Blocks" column to the "Blocks" link, and set the date format to yyyy-MM-dd.');
  return {
    // Jira's importer asks for headers without punctuation.
    header: ["Work item ID", "Parent", "Summary", "Work type", "Status", "Start date", "Due date", "Description", "Labels", ...Array.from({ length: maxBlocks }, () => "Blocks")],
    rows,
    warnings,
  };
}

// ---------- Asana (CSV importer: sections, subtasks by parent name, dependencies by task name) ----------

export function asanaTable(c: Committed): TableExport {
  const info = rowInfo(c);
  const warnings: string[] = [];
  const byId = new Map(info.map((r) => [r.t.id, r]));
  const top = (r: RowInfo): RowInfo => (r.t.parent ? top(byId.get(r.t.parent)!) : r);
  // Top-level summaries become sections; everything else is a task.
  const isSection = (r: RowInfo) => r.depth === 0 && r.t.kind === "summary";
  const commaNames = info.filter((r) => r.t.name.includes(",")).length;
  if (commaNames) warnings.push(`${commaNames} task name${commaNames > 1 ? "s contain" : " contains"} a comma; Asana splits dependency lists on commas, so links to ${commaNames > 1 ? "them" : "it"} may not map`);
  const names = new Map<string, number>();
  for (const r of info) names.set(r.t.name, (names.get(r.t.name) ?? 0) + 1);
  const dupes = [...names.values()].filter((n) => n > 1).length;
  if (dupes) warnings.push("some task names repeat; Asana links subtasks and dependencies by name, so rename duplicates first");
  return {
    header: ["Name", "Section/Column", "Parent task", "Start Date", "Due Date", "Assignee", "Notes", "Blocked By (Dependencies)", "Completed"],
    rows: info
      .filter((r) => !isSection(r))
      .map((r) => {
        const section = top(r);
        const parent = r.t.parent ? byId.get(r.t.parent)! : null;
        return [
          r.t.name,
          isSection(section) ? section.t.name : "",
          parent && !isSection(parent) ? parent.t.name : "",
          r.t.kind === "milestone" ? "" : day(r.start),
          day(r.lastDay),
          r.t.assign.map((a) => c.project.resources.get(a.resource)!.name).join(", "),
          r.t.notes ?? "",
          r.t.after.map((d) => byId.get(d.from)!.t.name).join(", "),
          r.progress >= 100 ? "TRUE" : "",
        ];
      }),
    warnings,
  };
}

// ---------- TeamGantt (CSV, work breakdown structure method: predecessors by WBS number) ----------

export function teamganttTable(c: Committed): TableExport {
  const info = rowInfo(c);
  const byId = new Map(info.map((r) => [r.t.id, r]));
  // A whole number is a project in TeamGantt, so the plan itself is "1" and tasks are 1.x.
  const wbs = (r: RowInfo) => `1.${r.wbs}`;
  const lossy = info.reduce((n, r) => n + r.t.after.filter((d) => d.type !== "FS").length, 0);
  return {
    header: ["WBS #", "Name/title", "Start date", "End date", "Predecessors", "Percent complete", "Comments"],
    rows: [
      ["1", c.project.name, day(c.schedule.start), day(info.reduce((m, r) => Math.max(m, r.lastDay), 0)), "", "", ""],
      ...info.map((r) => [wbs(r), r.t.name, day(r.start), day(r.lastDay), r.t.after.map((d) => wbs(byId.get(d.from)!)).join(", "), r.progress || "", r.t.notes ?? ""]),
    ],
    warnings: lossy ? [`${lossy} non finish-to-start link${lossy > 1 ? "s" : ""} exported as plain predecessors (TeamGantt's CSV only carries the predecessor)`] : [],
  };
}

// ---------- Wrike (Excel import: key / parent task / depends on "5FS+3d") ----------

export function wrikeTable(c: Committed): TableExport {
  const info = rowInfo(c);
  const rowOf = new Map(info.map((r) => [r.t.id, r.row]));
  return {
    header: ["key", "parent task", "title", "status", "priority", "assigned to", "start date", "duration", "end date", "depends on", "start date constraint", "description"],
    rows: info.map((r) => [
      r.row,
      r.t.parent ? rowOf.get(r.t.parent)! : "",
      r.t.name,
      r.progress >= 100 ? "Completed" : "Active",
      "",
      r.t.assign.map((a) => c.project.resources.get(a.resource)!.name).join(", "),
      minuteToDate(Math.floor(r.start / MIN_PER_DAY) * MIN_PER_DAY),
      "",
      minuteToDate(r.lastDay),
      r.t.after.map((d) => {
        const dep = rowDep(d, rowOf, c);
        return /^\d+$/.test(dep) ? `${dep}FS` : dep;
      }).join(", "),
      r.t.constraint.type === "SNET" && r.t.constraint.date !== undefined ? minuteToDate(Math.floor(r.t.constraint.date / MIN_PER_DAY) * MIN_PER_DAY) : "",
      r.t.notes ?? "",
    ]),
    warnings: [],
  };
}
