import { parseDep } from "../duration";
import type { DepType } from "../model";
import { MIN_PER_DAY } from "../time";
import { draftToYaml, type DraftCalendar, type DraftLag, type DraftResource, type DraftTask, type Existing, type ImportResult } from "./draft";
import { column, columns, norm, parseDurationText, parsePercent, parseWhen, text, type Cell, type Sheet } from "./table";

export type TableFlavor = "jira" | "asana" | "wrike" | "teamgantt" | "generic";

const has = (h: string[], ...names: string[]) => names.some((n) => column(h, n) >= 0);

/** Recognize the tool that produced a sheet from its headers. */
export function detectFlavor(header: string[]): TableFlavor {
  if (has(header, "Summary") && has(header, "Issue key", "Issue id", "Work item ID", "Issue Type", "Work type")) return "jira";
  if (has(header, "key") && has(header, "title") && has(header, "depends on", "parent task")) return "wrike";
  if (has(header, "WBS #", "WBS#") && has(header, "Name/title")) return "teamgantt";
  if (has(header, "Name") && has(header, "Section/Column", "Blocked By (Dependencies)", "Parent task")) return "asana";
  return "generic";
}

interface Cols {
  key: number;
  id: number;
  name: number;
  parent: number;
  wbs: number;
  level: number;
  type: number;
  start: number;
  finish: number;
  duration: number;
  /** Dependencies written with our ids ("api.SS+2d"). */
  depIds: number;
  /** Dependencies written MS Project style: row numbers, WBS codes, keys or names ("3SS+2d"). */
  deps: number[];
  /** Successors this row blocks (Jira outward links). */
  blocks: number[];
  progress: number;
  status: number;
  resources: number;
  notes: number;
  constraint: number;
  deadline: number;
  milestone: number;
  section: number;
}

function mapColumns(h: string[], flavor: TableFlavor): Cols {
  const c = (...a: string[]) => column(h, ...a);
  const base: Cols = {
    key: c("Row", "Unique ID", "UID", "Issue id", "Work item ID", "key", "Task ID", "ID"),
    id: c("ID"),
    name: c("Name", "Task Name", "Task", "Title", "Summary", "Name/title", "Item", "Activity"),
    parent: c("Parent", "Parent ID", "Parent id", "Parent task", "Parent Task", "parent task", "Parent key"),
    wbs: c("WBS", "WBS #", "Outline Number", "Outline number"),
    level: c("Outline Level", "Outline level", "Level", "Indent"),
    type: c("Type", "Task Type", "Issue Type", "Work type"),
    start: c("Start", "Start Date", "Start date", "Begin", "Custom field (Start date)", "Planned start", "Baseline Start"),
    finish: c("Finish", "Finish Date", "End", "End Date", "End date", "Due Date", "Due date", "Due", "Planned finish", "Deadline"),
    duration: c("Duration", "Duration (days)", "Original Estimate", "Original estimate", "Estimate"),
    depIds: c("Depends On"),
    deps: columns(h, "Predecessors", "Predecessor", "Dependencies", "Depends on", "Blocked By (Dependencies)", "Blocked By", "Inward issue link (Blocks)", "Is blocked by"),
    blocks: columns(h, "Blocks", "Outward issue link (Blocks)", "Successors", "Blocking (Dependencies)"),
    progress: c("Percent Complete", "% Complete", "%Complete", "Progress", "Percent complete", "Complete", "% Done"),
    status: c("Status", "Completed", "Completed At"),
    resources: c("Resources", "Resource Names", "Assignee", "Assignees", "assigned to", "Assigned To", "Owner", "People"),
    notes: c("Notes", "Description", "Comments", "description"),
    constraint: c("Constraint"),
    deadline: c("Deadline"),
    milestone: c("Milestone"),
    section: c("Section/Column", "Section", "Group", "Phase", "Epic"),
  };
  if (flavor === "jira") base.key = c("Issue id", "Work item ID", "Issue key");
  // Our own "Depends On" column holds ids; Wrike's "depends on" holds row codes like 5FS+3d.
  if (flavor !== "generic" || base.id < 0) base.depIds = -1;
  else base.deps = base.deps.filter((i) => i !== base.depIds);
  if (flavor === "asana") base.key = c("Task ID");
  // A "Deadline" column is a deadline, not the finish, when a real finish column exists.
  if (base.finish >= 0 && norm(h[base.finish]!) === "deadline") base.finish = c("Finish", "End", "End Date", "Due Date", "Due date");
  return base;
}

const DEP_TOKEN = /^(.+?)\s*(FS|SS|FF|SF)?\s*(?:([+-])\s*(\d+(?:\.\d+)?)\s*(%|e?(?:mins?|minutes?|m|hrs?|hours?|h|days?|d|wks?|weeks?|w|mons?|months?|mo)))?$/i;

/** Import a sheet from any supported tool. */
export interface TableImportOptions {
  name?: string;
  /** Used when the file doesn't name the project (most spreadsheets don't). */
  fallbackName?: string;
  calendar?: DraftCalendar;
  hoursPerDay?: number;
  existing?: Existing;
}

export function importTable(sheet: Sheet, source: string, opts: TableImportOptions = {}): ImportResult & { flavor: TableFlavor } {
  const { name, calendar, hoursPerDay: hoursPerDayIn } = opts;
  const flavor = detectFlavor(sheet.header);
  const h = sheet.header;
  const col = mapColumns(h, flavor);
  if (col.name < 0) throw new Error(`${source}: no task name column found (looked for Name, Task Name, Title, Summary). Columns: ${h.join(", ")}`);
  const warnings: string[] = [];
  const hoursPerDay = hoursPerDayIn ?? 8;
  const get = (r: Cell[], i: number) => (i >= 0 ? r[i] : undefined);
  let rows = sheet.rows.filter((r) => text(get(r, col.name)));

  // TeamGantt: the whole-number WBS row is the project itself.
  let projectName = name;
  if (flavor === "teamgantt") {
    const projectRows = rows.filter((r) => /^\d+$/.test(text(get(r, col.wbs))));
    if (projectRows.length > 1) warnings.push(`${source} holds ${projectRows.length} projects; importing them all into one plan`);
    if (projectRows.length === 1) {
      projectName ??= text(get(projectRows[0]!, col.name));
      rows = rows.filter((r) => r !== projectRows[0]);
    }
  }

  // ---- keys and lookups ----
  const keyOf = (r: Cell[], i: number) => text(get(r, col.key)) || String(i + 1);
  const keys = rows.map(keyOf);
  if (new Set(keys).size !== keys.length) {
    warnings.push("row identifiers repeat; using row numbers instead");
    keys.splice(0, keys.length, ...rows.map((_, i) => String(i + 1)));
  }
  // Two namespaces: WBS codes ("1.2") and everything else (keys, ids, row numbers, names). They overlap ("2").
  const byRef = new Map<string, string>();
  const byWbs = new Map<string, string>();
  const add = (map: Map<string, string>, ref: string, key: string) => {
    if (ref && !map.has(ref.toLowerCase())) map.set(ref.toLowerCase(), key);
  };
  const wbsOf = (r: Cell[]) => {
    const w = text(get(r, col.wbs)).replace(/\.$/, "");
    return flavor === "teamgantt" ? w.replace(/^\d+\./, "") : w;
  };
  rows.forEach((r, i) => {
    const key = keys[i]!;
    add(byRef, key, key);
    add(byRef, text(get(r, col.id)), key);
    if (flavor === "jira") add(byRef, text(get(r, column(h, "Issue key"))), key);
    add(byRef, String(i + 1), key);
    add(byWbs, wbsOf(r), key);
  });
  rows.forEach((r, i) => add(byRef, text(get(r, col.name)), keys[i]!)); // names last: ids and row numbers win
  // TeamGantt references predecessors by WBS; everyone else by key/row/name, with WBS as a fallback.
  const resolve = (ref: string) => {
    const k = ref.trim().toLowerCase();
    const w = flavor === "teamgantt" ? k.replace(/^\d+\./, "") : k;
    return flavor === "teamgantt" ? byWbs.get(w) ?? byRef.get(k) : byRef.get(k) ?? byWbs.get(k);
  };
  const ourIds = new Set(rows.map((r) => text(get(r, col.id))).filter(Boolean));

  // ---- hierarchy ----
  const parentOf = new Map<string, string>();
  rows.forEach((r, i) => {
    const key = keys[i]!;
    const p = text(get(r, col.parent));
    if (p) {
      const pk = resolve(p);
      if (pk && pk !== key) parentOf.set(key, pk);
      else if (!pk) warnings.push(`"${text(get(r, col.name))}": parent "${p}" not found`);
      return;
    }
    const wbs = wbsOf(r);
    if (wbs.includes(".")) {
      const up = wbs.slice(0, wbs.lastIndexOf("."));
      const pk = byWbs.get(up.toLowerCase());
      if (pk && pk !== key) parentOf.set(key, pk);
    }
  });
  if (col.parent < 0 && col.wbs < 0 && col.level >= 0) {
    const stack: { level: number; key: string }[] = [];
    rows.forEach((r, i) => {
      const level = Number(text(get(r, col.level))) || 1;
      while (stack.length && stack.at(-1)!.level >= level) stack.pop();
      if (stack.length) parentOf.set(keys[i]!, stack.at(-1)!.key);
      stack.push({ level, key: keys[i]! });
    });
  }

  // Asana sections / generic group columns become summary tasks when nothing else gives structure.
  const sectionTasks: DraftTask[] = [];
  if (col.section >= 0 && (flavor === "asana" || (col.parent < 0 && col.wbs < 0 && col.level < 0))) {
    const sections = new Map<string, string>();
    rows.forEach((r, i) => {
      const s = text(get(r, col.section));
      const key = keys[i]!;
      if (!s || parentOf.has(key) || resolve(s) === key) return;
      const existing = resolve(s);
      if (existing && existing !== key) return void parentOf.set(key, existing);
      if (!sections.has(s)) {
        const sk = `section:${s}`;
        sections.set(s, sk);
        sectionTasks.push({ key: sk, name: s, deps: [], assign: [] });
      }
      parentOf.set(key, sections.get(s)!);
    });
  }

  // ---- resources ----
  const resources: DraftResource[] = [];
  const resKey = new Map<string, string>();
  const resourceRefs = (v: Cell | undefined) =>
    text(v)
      .split(/[;,]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const m = /^(.*?)\s*\[(\d+(?:\.\d+)?)%\]$/.exec(s);
        const nm = (m ? m[1]! : s).trim();
        if (!resKey.has(nm.toLowerCase())) {
          resKey.set(nm.toLowerCase(), nm);
          resources.push({ key: nm, name: nm.includes("@") ? nm.split("@")[0]!.replace(/[._]/g, " ") : nm });
        }
        return { resourceKey: resKey.get(nm.toLowerCase())!, units: m ? Number(m[2]) / 100 : 1 };
      });

  // ---- dependencies ----
  const parseRefs = (cell: Cell | undefined, rowName: string): DraftTask["deps"] => {
    const out: DraftTask["deps"] = [];
    const raw = text(cell);
    if (!raw) return out;
    for (const tok of raw.split(/[,;]\s*|\n/).map((s) => s.trim()).filter(Boolean)) {
      const direct = resolve(tok);
      if (direct) {
        out.push({ fromKey: direct, type: "FS" });
        continue;
      }
      const m = DEP_TOKEN.exec(tok);
      const k = m && resolve(m[1]!.trim());
      if (!m || !k) {
        warnings.push(`"${rowName}": dependency "${tok}" not found`);
        continue;
      }
      let lag: DraftLag | undefined;
      if (m[4] !== undefined) {
        const sign = m[3] === "-" ? -1 : 1;
        if (m[5] === "%") lag = { kind: "percent", value: sign * Number(m[4]) };
        else {
          const d = parseDurationText(`${m[4]} ${m[5]}`, hoursPerDay);
          if (d) lag = { kind: d.elapsed ? "elapsed" : "work", value: sign * d.minutes };
        }
      }
      out.push({ fromKey: k, type: (m[2]?.toUpperCase() ?? "FS") as DepType, ...(lag && { lag }) });
    }
    return out;
  };

  // ---- tasks ----
  const tasks: DraftTask[] = rows.map((r, i) => {
    const key = keys[i]!;
    const nm = text(get(r, col.name));
    const start = parseWhen(get(r, col.start));
    const end = parseWhen(get(r, col.finish));
    const typeText = text(get(r, col.type)).toLowerCase();
    const durText = get(r, col.duration);
    const dur = parseDurationText(durText, hoursPerDay, { bareUnit: flavor === "jira" ? "s" : "d" });
    const milestone = typeText === "milestone" || /^(true|yes|1|x)$/i.test(text(get(r, col.milestone))) || (dur?.minutes === 0 && text(durText) !== "") || text(get(r, column(h, "Labels"))).toLowerCase().includes("milestone");

    let deps: DraftTask["deps"] = [];
    const idRefs = text(get(r, col.depIds));
    if (idRefs) {
      for (const ref of idRefs.split(",").map((s) => s.trim()).filter(Boolean)) {
        const d = parseDep(ref, ourIds, { hoursPerDay, daysPerWeek: 5 });
        const k = d && resolve(d.from);
        if (!d || !k) {
          warnings.push(`"${nm}": dependency "${ref}" not found`);
          continue;
        }
        const lag: DraftLag | undefined = d.lag.kind === "percent" ? { kind: "percent", value: d.lag.value } : d.lag.minutes ? { kind: d.lag.kind, value: d.lag.minutes } : undefined;
        deps.push({ fromKey: k, type: d.type, ...(lag && { lag }) });
      }
    } else for (const ci of col.deps) deps = deps.concat(parseRefs(get(r, ci), nm));

    const statusText = text(get(r, col.status)).toLowerCase();
    let progress = parsePercent(get(r, col.progress));
    if (progress === undefined && statusText) progress = /^(done|closed|resolved|complete|completed|true)$/.test(statusText) || /^\d{4}-/.test(statusText) ? 100 : /progress|review|active/.test(statusText) ? 50 : undefined;

    const constraintText = text(get(r, col.constraint));
    const cm = /^(ASAP|ALAP|SNET|SNLT|FNET|FNLT|MSO|MFO)(?:\s+(.+))?$/i.exec(constraintText);
    const cdate = cm?.[2] ? parseWhen(cm[2]) : null;
    const deadline = parseWhen(get(r, col.deadline));

    // Date-only finishes mean "by the end of that day".
    const finish = end ? (end.dateOnly ? end.t + MIN_PER_DAY : end.t) : undefined;
    return {
      key,
      id: text(get(r, col.id)) || (flavor === "jira" ? text(get(r, column(h, "Issue key"))) : undefined),
      name: nm,
      parentKey: parentOf.get(key),
      milestone,
      duration: milestone ? 0 : dur && dur.minutes > 0 && flavor !== "jira" ? dur.minutes : undefined,
      elapsed: dur?.elapsed,
      start: start?.t ?? (milestone && end ? end.t : undefined),
      finish,
      deps,
      constraint: cm ? { type: cm[1]!.toUpperCase() as NonNullable<DraftTask["constraint"]>["type"], ...(cdate && { date: cdate.t }) } : undefined,
      deadline: deadline ? deadline.t + (deadline.dateOnly ? MIN_PER_DAY - 1 : 0) : undefined,
      progress,
      assign: resourceRefs(get(r, col.resources)),
      notes: text(get(r, col.notes)) || undefined,
    };
  });

  // Jira-style outward links: "A blocks B" → B depends on A.
  if (col.blocks.length) {
    const byKey = new Map(tasks.map((t) => [t.key, t]));
    rows.forEach((r, i) => {
      for (const ci of col.blocks) for (const d of parseRefs(get(r, ci), tasks[i]!.name)) {
        const succ = byKey.get(d.fromKey);
        if (succ && !succ.deps.some((x) => x.fromKey === keys[i])) succ.deps.push({ fromKey: keys[i]!, type: "FS" });
      }
    });
  }

  const all = [...sectionTasks, ...tasks];
  // Sections first so they're defined before their tasks; draftToYaml keeps children under parents.
  const result = draftToYaml({ name: projectName || opts.fallbackName || source.replace(/\.[^.]+$/, ""), resources, tasks: all, calendar, hoursPerDay }, source, warnings, opts.existing);
  return { ...result, flavor };
}
