import { strFromU8, strToU8 } from "fflate";
import { formatDep, formatDuration } from "../duration";
import type { Committed } from "../edit";
import { formatDate, formatDateTime, MIN_PER_DAY } from "../time";
import type { DraftCalendar, Existing, ImportResult } from "./draft";
import { importTable, type TableFlavor } from "./import-table";
import { exportMspdi, importMspdi, looksLikeMspdi } from "./mspdi";
import { parseCsv, toCsv } from "./table";
import { asanaTable, genericTable, jiraTable, rowInfo, teamganttTable, wrikeTable } from "./tables";
import { isXlsx, readXlsx, writeXlsx } from "./xlsx";

export { draftToYaml, type Draft, type DraftTask, type ImportResult } from "./draft";
export { exportMspdi, importMspdi } from "./mspdi";
export { parseCsv, toCsv } from "./table";
export { readXlsx, writeXlsx } from "./xlsx";

export type ExportFormat = "mspdi" | "xlsx" | "csv" | "jira-csv" | "asana-csv" | "teamgantt-csv" | "wrike-xlsx" | "ics" | "json";

export interface FormatInfo {
  id: ExportFormat;
  label: string;
  ext: string;
  mime: string;
  /** Where the file goes. */
  apps: string;
}

/** Every export, in the order the UI lists them. */
export const EXPORT_FORMATS: FormatInfo[] = [
  { id: "mspdi", label: "Microsoft Project XML", ext: "xml", mime: "application/xml", apps: "MS Project, Smartsheet, Primavera P6, ProjectLibre, GanttProject" },
  { id: "xlsx", label: "Excel workbook", ext: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", apps: "Excel, monday.com, Smartsheet, ClickUp, Google Sheets" },
  { id: "csv", label: "CSV", ext: "csv", mime: "text/csv", apps: "ClickUp, monday.com, Notion, Airtable, any spreadsheet" },
  { id: "jira-csv", label: "Jira CSV", ext: "csv", mime: "text/csv", apps: "Jira Cloud and Data Center (CSV importer)" },
  { id: "asana-csv", label: "Asana CSV", ext: "csv", mime: "text/csv", apps: "Asana (CSV importer)" },
  { id: "teamgantt-csv", label: "TeamGantt CSV", ext: "csv", mime: "text/csv", apps: "TeamGantt (WBS import)" },
  { id: "wrike-xlsx", label: "Wrike Excel", ext: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", apps: "Wrike (Excel import)" },
  { id: "ics", label: "Calendar (iCal)", ext: "ics", mime: "text/calendar", apps: "Google Calendar, Outlook, Apple Calendar: milestones, deadlines, phases" },
  { id: "json", label: "JSON (computed schedule)", ext: "json", mime: "application/json", apps: "Scripts, BI tools, agents" },
];

export interface ExportResult {
  data: string | Uint8Array;
  filename: string;
  mime: string;
  warnings: string[];
}

const fileBase = (c: Committed) => c.project.name.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").toLowerCase() || "plan";

export function exportPlan(c: Committed, format: ExportFormat): ExportResult {
  const info = EXPORT_FORMATS.find((f) => f.id === format);
  if (!info) throw new Error(`unknown export format "${format}" (use ${EXPORT_FORMATS.map((f) => f.id).join(", ")})`);
  const suffix = format.endsWith("-csv") || format === "wrike-xlsx" ? `-${format.split("-")[0]}` : "";
  const filename = `${fileBase(c)}${suffix}.${info.ext}`;
  const done = (data: string | Uint8Array, warnings: string[] = []): ExportResult => ({ data, filename, mime: info.mime, warnings });
  switch (format) {
    case "mspdi":
      return done(exportMspdi(c));
    case "csv": {
      const t = genericTable(c, "text");
      return done(toCsv(t.header, t.rows), t.warnings);
    }
    case "xlsx": {
      const t = genericTable(c, "date");
      return done(writeXlsx(c.project.name, t.header, t.rows), t.warnings);
    }
    case "jira-csv": {
      const t = jiraTable(c);
      return done(toCsv(t.header, t.rows), t.warnings);
    }
    case "asana-csv": {
      const t = asanaTable(c);
      return done(toCsv(t.header, t.rows), t.warnings);
    }
    case "teamgantt-csv": {
      const t = teamganttTable(c);
      return done(toCsv(t.header, t.rows), t.warnings);
    }
    case "wrike-xlsx": {
      const t = wrikeTable(c);
      return done(writeXlsx(c.project.name, t.header, t.rows), t.warnings);
    }
    case "ics":
      return done(exportIcs(c));
    case "json":
      return done(JSON.stringify(exportJson(c), null, 2) + "\n");
  }
}

// ---------- import ----------

export type ImportFormat = "mspdi" | "xlsx" | "csv";

export interface PlanImport extends ImportResult {
  format: ImportFormat;
  /** Which tool's layout a table was recognized as. */
  flavor?: TableFlavor;
}

/** Import any supported file: MS Project XML, CSV or Excel from MS Project, Jira, Asana, Wrike, TeamGantt, Smartsheet… */
export function importPlan(filename: string, bytes: Uint8Array | string, opts: { name?: string; base?: Committed } = {}): PlanImport {
  const lower = filename.toLowerCase();
  const base = opts.base;
  // Importing into an existing plan keeps its ids (matched by name) so diffs and references stay meaningful,
  // and its calendar and name when the file has none (spreadsheets don't).
  const existing = base ? existingIds(base) : undefined;
  const table = {
    name: opts.name,
    fallbackName: base?.project.name,
    calendar: base ? draftCalendarOf(base) : undefined,
    hoursPerDay: base?.project.hoursPerDay,
    existing,
  };
  if (typeof bytes !== "string" && isXlsx(bytes)) return { ...importTable(readXlsx(bytes), filename, table), format: "xlsx" };
  if (lower.endsWith(".mpp")) throw new Error("binary .mpp files can't be read; in MS Project use File › Save As › XML Format (*.xml), then import that");
  if (lower.endsWith(".xls")) throw new Error("legacy .xls files aren't supported; save as .xlsx or .csv and import that");
  const text = typeof bytes === "string" ? bytes : decode(bytes);
  if (lower.endsWith(".xml") || looksLikeMspdi(text)) return { ...importMspdi(text, filename, existing), format: "mspdi" };
  return { ...importTable(parseCsv(text), filename, table), format: "csv" };
}

function existingIds(c: Committed): Existing {
  const unique = <T extends { id: string; name: string }>(items: Iterable<T>) => {
    const count = new Map<string, number>();
    const all = [...items];
    for (const x of all) count.set(x.name.trim().toLowerCase(), (count.get(x.name.trim().toLowerCase()) ?? 0) + 1);
    return new Map(all.filter((x) => count.get(x.name.trim().toLowerCase()) === 1).map((x) => [x.name.trim().toLowerCase(), x.id]));
  };
  return { taskIds: unique(c.project.tasks), resourceIds: unique(c.project.resources.values()) };
}

function draftCalendarOf(c: Committed): DraftCalendar {
  const spec = c.project.calendars.get(c.project.calendar)!.spec;
  const names = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
  const days = [...spec.holidays].sort((a, b) => a - b);
  const runs: [number, number][] = [];
  for (const d of days) {
    const last = runs.at(-1);
    if (last && d === last[1] + 1) last[1] = d;
    else runs.push([d, d]);
  }
  return {
    workdays: names.filter((_, i) => spec.week[i]!.length > 0),
    hours: (spec.week.find((h) => h.length) ?? [[480, 1020]]).map(([a, b]) => [a, b] as [number, number]),
    holidays: runs.map(([a, b]) => [formatDate(a * MIN_PER_DAY), formatDate(b * MIN_PER_DAY)] as [string, string]),
  };
}

function decode(bytes: Uint8Array): string {
  // UTF-16 with BOM (Excel's "Unicode text"), else UTF-8.
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  return strFromU8(bytes);
}

export const toBytes = (data: string | Uint8Array) => (typeof data === "string" ? strToU8(data) : data);

// ---------- iCalendar ----------

function exportIcs(c: Committed): string {
  const stamp = formatDateTime(Date.now() / 60000).replace(/[-:]/g, "") + "00Z";
  const dayVal = (t: number) => formatDate(t).replace(/-/g, "");
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//SimpleGantt//EN", "CALSCALE:GREGORIAN", `X-WR-CALNAME:${esc(c.project.name)}`];
  const event = (uid: string, summary: string, from: number, toExclusive: number, desc?: string) => {
    lines.push("BEGIN:VEVENT", `UID:${uid}@simplegantt`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${dayVal(from)}`, `DTEND;VALUE=DATE:${dayVal(toExclusive)}`, `SUMMARY:${esc(summary)}`);
    if (desc) lines.push(`DESCRIPTION:${esc(desc)}`);
    lines.push("END:VEVENT");
  };
  for (const r of rowInfo(c)) {
    const t = r.t;
    const startDay = Math.floor(r.start / MIN_PER_DAY) * MIN_PER_DAY;
    if (t.kind === "milestone") event(t.id, `◆ ${t.name}`, startDay, startDay + MIN_PER_DAY, t.notes);
    else if (t.kind === "summary" && r.depth === 0) event(t.id, t.name, startDay, r.lastDay + MIN_PER_DAY, t.notes);
    if (t.deadline !== undefined) {
      const d = Math.floor(t.deadline / MIN_PER_DAY) * MIN_PER_DAY;
      event(`${t.id}-deadline`, `Deadline: ${t.name}`, d, d + MIN_PER_DAY);
    }
  }
  lines.push("END:VCALENDAR");
  // RFC 5545: CRLF line endings, lines folded at 75 octets.
  return lines.map((l) => (l.length > 74 ? l.match(/.{1,73}/g)!.join("\r\n ") : l)).join("\r\n") + "\r\n";
}

// ---------- JSON ----------

function exportJson(c: Committed) {
  const perDay = c.project.hoursPerDay * 60;
  return {
    project: { name: c.project.name, start: formatDateTime(c.schedule.start), finish: formatDateTime(c.schedule.finish), criticalPath: c.schedule.criticalPath },
    tasks: rowInfo(c).map((r) => {
      const s = c.schedule.tasks.get(r.t.id)!;
      return {
        id: r.t.id,
        wbs: r.wbs,
        name: r.t.name,
        kind: r.t.kind,
        parent: r.t.parent ?? null,
        start: formatDateTime(s.start),
        finish: formatDateTime(s.finish),
        duration: r.t.kind === "summary" ? formatDuration({ minutes: s.duration, elapsed: false }, c.project) : formatDuration(r.t.duration, c.project),
        progress: s.progress,
        critical: s.critical,
        totalSlackDays: Math.round((s.totalSlack / perDay) * 100) / 100,
        after: r.t.after.map((d) => formatDep(d, c.project)),
        drivers: s.drivers,
        assign: r.t.assign.map((a) => ({ resource: a.resource, units: a.units })),
        deadline: r.t.deadline === undefined ? null : formatDateTime(r.t.deadline),
        notes: r.t.notes ?? null,
      };
    }),
  };
}
