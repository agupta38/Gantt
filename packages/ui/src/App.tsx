import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Gantt, Willow, WillowDark, type IApi } from "@svar-ui/react-gantt";
import {
  diffVersions,
  EditError,
  formatDate,
  formatDuration,
  ProjectEditor,
  resourceLoad,
  summarizeDiff,
  validateText,
  EXPORT_FORMATS,
  type Committed,
  type DepType,
  type Diagnostic,
  type ExportFormat,
  type Task,
} from "@simplegantt/core";
import { columns, TaskBar, TodayLine } from "./bars";
import { DetailDrawer } from "./DetailDrawer";
import { lagText as lagOf, taskPath, taskPathCss } from "./deps";
import { downloadExport, ExportMenu } from "./ExportMenu";
import { LinkPopover, type LinkRef } from "./LinkPopover";
import { useLinkInteractions } from "./linking";
import { Palette, type PaletteAction, type PaletteMode } from "./Palette";
import { addDays, dateToMinute, dayDate, isoDay, linkDepType, structureKey, toRows, type Link, type Row } from "./rows";
import { useFileState } from "./sync";
import { RowActions } from "./RowActions";
import { attachRowDrag } from "./rowDrag";

type Theme = "dark" | "light";
type Parsed = { ok: true; c: Committed } | { ok: false; diagnostics: Diagnostic[] };

const fmtDay = (m: number) => new Date(`${formatDate(m)}T00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

const DEBUG = new URLSearchParams(location.search).has("debug");
export function timed<T>(label: string, fn: () => T): T {
  if (!DEBUG) return fn();
  const t = performance.now();
  const r = fn();
  console.log(`[sg] ${label}: ${(performance.now() - t).toFixed(1)}ms`);
  return r;
}

// Recent results by file text: an edit is validated once, then reused when the new text arrives.
const parsedCache = new Map<string, Parsed>();
function parse(text: string): Parsed {
  const hit = parsedCache.get(text);
  if (hit) return hit;
  const r = parseUncached(text);
  parsedCache.set(text, r);
  if (parsedCache.size > 4) parsedCache.delete(parsedCache.keys().next().value!);
  return r;
}

function parseUncached(text: string): Parsed {
  try {
    return { ok: true, c: timed("parse+schedule", () => validateText(text)) };
  } catch (e) {
    if (e instanceof EditError) return { ok: false, diagnostics: e.diagnostics.length ? e.diagnostics : [{ severity: "error", path: [], message: e.message }] };
    return { ok: false, diagnostics: [{ severity: "error", path: [], message: String(e) }] };
  }
}

function storedTheme(): Theme {
  try {
    const s = localStorage.getItem("sg-theme");
    if (s === "dark" || s === "light") return s;
  } catch { /* storage unavailable */ }
  return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

const monthYear = (d: Date) => d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
const shortDay = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
const ZOOM = [
  { name: "Day", minCellWidth: 28, maxCellWidth: 64, scales: [{ unit: "month", step: 1, format: monthYear }, { unit: "day", step: 1, format: (d: Date) => String(d.getDate()) }] },
  { name: "Week", minCellWidth: 72, maxCellWidth: 180, scales: [{ unit: "month", step: 1, format: monthYear }, { unit: "week", step: 1, format: shortDay }] },
  { name: "Month", minCellWidth: 90, maxCellWidth: 260, scales: [{ unit: "year", step: 1, format: (d: Date) => String(d.getFullYear()) }, { unit: "month", step: 1, format: (d: Date) => d.toLocaleDateString("en-US", { month: "short" }) }] },
  { name: "Quarter", minCellWidth: 90, maxCellWidth: 260, scales: [{ unit: "year", step: 1, format: (d: Date) => String(d.getFullYear()) }, { unit: "quarter", step: 1, format: (d: Date) => `Q${Math.floor(d.getMonth() / 3) + 1}` }] },
];
const zoomLevels = ZOOM.map(({ name: _name, ...l }) => l);

const isTyping = (e: KeyboardEvent) => {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
};
const list = (s: string) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

export function App() {
  const { state, connected, write, accept, reject } = useFileState();
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const [zoom, setZoom] = useState(0);
  const [showCritical, setShowCritical] = useState(true);
  const [showSlack, setShowSlack] = useState(true);
  const [palette, setPalette] = useState<{ open: boolean; mode: PaletteMode }>({ open: false, mode: "commands" });
  // undefined uses the keyboard selection; null explicitly creates a root task.
  const addAnchor = useRef<string | null | undefined>(undefined);
  const openNewTask = useCallback((anchor?: string | null) => {
    addAnchor.current = anchor;
    setPalette({ open: true, mode: "new-task" });
  }, []);
  const [problemsOpen, setProblemsOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [barsHost, setBarsHost] = useState<HTMLElement | null>(null);
  const [tick, setTick] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "critical" | "late">("all");
  const [showPath, setShowPath] = useState(true);
  const [link, setLink] = useState<LinkRef | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [notice, setNotice] = useState<{ title: string; lines: string[] } | null>(null);
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const overlayOpen = useRef(false);
  overlayOpen.current = !!link || menuOpen;
  const apiRef = useRef<IApi | null>(null);
  const undo = useRef<{ before: string; after: string }[]>([]);
  const redo = useRef<{ before: string; after: string }[]>([]);
  const pendingSelect = useRef<string | null>(null);

  useEffect(() => {
    try { localStorage.setItem("sg-theme", theme); } catch { /* storage unavailable */ }
    document.documentElement.style.colorScheme = theme;
  }, [theme]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 9000);
    return () => clearTimeout(t);
  }, [notice]);

  // ---- derive the plan from the file ----
  const current = useMemo(() => (state ? parse(state.text) : null), [state?.text]);
  const lastGood = useRef<Committed | null>(null);
  if (current?.ok) lastGood.current = current.c;
  const c = lastGood.current;
  const acceptedC = useMemo(() => {
    if (!state || state.accepted === state.text) return null;
    const p = parse(state.accepted);
    return p.ok ? p.c : null;
  }, [state?.accepted, state?.text]);
  const pending = !!(state && current?.ok && acceptedC && state.accepted !== state.text);
  const diff = useMemo(() => (pending && c && acceptedC ? diffVersions(acceptedC, c) : null), [pending, c, acceptedC]);
  const rawView = useMemo(() => (c ? timed("toRows", () => toRows(c, pending ? acceptedC : null, diff)) : null), [c, pending, acceptedC, diff]);
  const view = useMemo(() => {
    if (!rawView) return null;
    if (filter === "all") return rawView;
    const { rows, links } = rawView;
    const keep = new Set<string>();
    if (filter === "critical") { for (const r of rows) if ((r as Row).isCritical || r.type === "summary") keep.add(String(r.id)); }
    else if (filter === "late") { for (const r of rows) if ((r as unknown as {late:boolean}).late || r.type === "summary") keep.add(String(r.id)); }
    const byId = new Map(rows.map((r) => [String(r.id), r] as const));
    for (const id of [...keep]) {
      let cur: Row | undefined = byId.get(id);
      while (cur?.parent) { keep.add(String(cur.parent)); cur = byId.get(String(cur.parent)); }
    }
    return { rows: rows.filter((r) => keep.has(String(r.id))), links: links.filter((l) => keep.has(String(l.source)) && keep.has(String(l.target))) };
  }, [rawView, filter]);
  const warnings = useMemo(() => (c ? timed("warnings", () => [...c.diagnostics.filter((d) => d.severity === "warning"), ...resourceLoad(c.project, c.schedule).diagnostics]) : []), [c]);
  const errors = current && !current.ok ? current.diagnostics.filter((d) => d.severity === "error") : [];
  const pathCss = useMemo(() => (c && selectedId && showPath && c.project.tasks.some((t) => t.id === selectedId) ? taskPathCss(taskPath(c, selectedId), selectedId) : ""), [c, selectedId, showPath]);

  const cRef = useRef(c);
  cRef.current = c;
  const stateRef = useRef(state);
  stateRef.current = state;

  // ---- edits: always through the core editor, validated before writing ----
  const applyEdit = useCallback(
    async (fn: (e: ProjectEditor, c: Committed) => string | void) => {
      const st = stateRef.current;
      const cc = cRef.current;
      if (!st || !cc) return;
      let next: string;
      try {
        const e = timed("editor parse", () => new ProjectEditor(st.text));
        const sel = fn(e, cc);
        next = timed("editor toString", () => e.toString());
        const checked = parse(next);
        if (!checked.ok) throw new EditError(checked.diagnostics[0]?.message ?? "invalid plan", checked.diagnostics);
        if (sel) pendingSelect.current = sel;
      } catch (err) {
        setToast(err instanceof Error ? err.message : String(err));
        return;
      }
      if (next === st.text) return;
      undo.current.push({ before: st.text, after: next });
      redo.current = [];
      const r = await write(next);
      if (!r.ok) setToast(r.error ?? "could not save");
    },
    [write],
  );

  const history = useCallback(
    async (dir: "undo" | "redo") => {
      const st = stateRef.current;
      const from = dir === "undo" ? undo.current : redo.current;
      const to = dir === "undo" ? redo.current : undo.current;
      const step = from.at(-1);
      if (!st || !step) return;
      if (st.text !== (dir === "undo" ? step.after : step.before)) {
        setToast("the file changed since that edit; nothing to " + dir);
        from.length = 0;
        return;
      }
      from.pop();
      to.push(step);
      const r = await write(dir === "undo" ? step.before : step.after);
      if (!r.ok) setToast(r.error ?? `could not ${dir}`);
    },
    [write],
  );

  const selected = (): Task | undefined => {
    const id = apiRef.current?.getState().selected?.[0];
    return id === undefined ? undefined : cRef.current?.project.tasks.find((t) => t.id === String(id));
  };
  const siblings = (cc: Committed, t: Task) => cc.project.tasks.filter((x) => x.parent === t.parent);

  const ops = useMemo(
    () => ({
      addTask: (name: string) =>
        applyEdit((e, cc) => {
          const anchor = addAnchor.current;
          const sel = anchor === undefined ? selected() : cc.project.tasks.find((t) => t.id === anchor);
          if (anchor && !sel) throw new EditError("The task was removed; choose a new insertion point.");
          if (!sel) return e.add({ name, duration: "1d" });
          // Insert right after the selected task (and its subtasks), as its sibling.
          const sibs = siblings(cc, sel);
          const next = sibs[sibs.indexOf(sel) + 1];
          return e.add({ name, duration: "1d", ...(sel.parent && { parent: sel.parent }) }, next ? { before: next.id } : {});
        }),
      indent: () =>
        applyEdit((e, cc) => {
          const t = selected();
          if (!t) return;
          const sibs = siblings(cc, t);
          const prev = sibs[sibs.indexOf(t) - 1];
          if (!prev) throw new EditError("nothing above to indent under");
          if (prev.kind === "milestone") throw new EditError(`"${prev.name}" is a milestone and cannot have subtasks`);
          // Like MS Project: a task that gains subtasks becomes a summary and drops its own duration.
          if (prev.kind === "task") e.set(prev.id, { duration: null, progress: null });
          e.move(t.id, { parent: prev.id });
          return t.id;
        }),
      outdent: () =>
        applyEdit((e) => {
          const t = selected();
          if (!t?.parent) return;
          e.move(t.id, { after: t.parent });
          return t.id;
        }),
      shift: (dir: -1 | 1) =>
        applyEdit((e, cc) => {
          const t = selected();
          if (!t) return;
          const sibs = siblings(cc, t);
          const other = sibs[sibs.indexOf(t) + dir];
          if (!other) return;
          e.move(t.id, dir < 0 ? { before: other.id } : { after: other.id });
          return t.id;
        }),
      remove: () => {
        const t = selected();
        const cc = cRef.current;
        if (!t || !cc) return;
        const kids = cc.project.tasks.filter((x) => x.parent === t.id).length;
        if (kids && !confirm(`Delete “${t.name}” and everything under it?`)) return;
        void applyEdit((e) => void e.remove(t.id, { recursive: true }));
      },
    }),
    [applyEdit],
  );

  useEffect(() => {
    if (!rootEl) return;
    const detach = attachRowDrag(rootEl, {
      tasks: () => cRef.current?.project.tasks ?? [],
      select: (id) => { apiRef.current?.exec("select-task", { id, show: true }); },
      move: (id, target, placement) => { void applyEdit((e) => { e.move(id, { [placement]: target }); return id; }); },
    });
    const add = (ev: Event) => openNewTask((ev as CustomEvent<string>).detail);
    rootEl.addEventListener("sg-add-task", add);
    return () => { detach(); rootEl.removeEventListener("sg-add-task", add); };
  }, [rootEl, applyEdit, openNewTask]);

  const gridColumns = useMemo(() => [
    { id: "actions", header: "", width: 34, cell: RowActions, sort: false, resize: false },
    ...columns,
  ], []);

  // ---- SVAR: initial load, then patch changed rows (reload only when the tree changes) ----
  const [ganttData, setGanttData] = useState<{ tasks: Row[]; links: Link[] } | null>(null);
  const prev = useRef<{ key: string; rows: Map<string, string>; links: Set<string> } | null>(null);
  useLayoutEffect(() => {
    if (!view) return;
    const t0 = performance.now();
    const key = structureKey(view.rows);
    const sigs = new Map(view.rows.map((r) => [r.id, JSON.stringify(r)]));
    const api = apiRef.current;
    const changed = prev.current ? view.rows.filter((r) => prev.current!.rows.get(r.id) !== sigs.get(r.id)).length : Infinity;
    if (!prev.current || prev.current.key !== key || !api || changed > 1500) {
      // New tree, or so many changes that one reload beats patching task by task.
      setGanttData({ tasks: view.rows, links: view.links });
    } else {
      for (const r of view.rows) {
        if (prev.current.rows.get(r.id) === sigs.get(r.id)) continue;
        const { id, ...task } = r;
        api.exec("update-task", { id, task, eventSource: "engine", skipUndo: true });
      }
      const nextIds = new Set(view.links.map((l) => l.id));
      for (const l of view.links) if (!prev.current.links.has(l.id)) api.exec("add-link", { id: l.id, link: l, eventSource: "engine" });
      for (const id of prev.current.links) if (!nextIds.has(id)) api.exec("delete-link", { id, eventSource: "engine" } as never);
    }
    prev.current = { key, rows: sigs, links: new Set(view.links.map((l) => l.id)) };
    if (DEBUG) console.log(`[sg] svar sync: ${(performance.now() - t0).toFixed(1)}ms (at ${performance.now().toFixed(0)}ms)`);
    setTick((n) => n + 1);
  }, [view]);

  // Re-select after reloads (e.g. a task we just added or moved).
  useEffect(() => {
    const id = pendingSelect.current;
    if (!id || !apiRef.current) return;
    const r = requestAnimationFrame(() => {
      if (cRef.current?.project.tasks.some((t) => t.id === id)) apiRef.current?.exec("select-task", { id, show: true });
      pendingSelect.current = null;
    });
    return () => cancelAnimationFrame(r);
  }, [ganttData, tick]);

  // SVAR lays out a new zoom after our render; re-place the today line once it has.
  useEffect(() => {
    let r = requestAnimationFrame(() => (r = requestAnimationFrame(() => setTick((n) => n + 1))));
    return () => cancelAnimationFrame(r);
  }, [zoom, ganttData]);

  const handlers = useRef({
    updateTask: (_ev: { id: string; task: Partial<Row>; diff?: number }) => {},
    addLink: (_l: { source: string; target: string; type: string }) => {},
    deleteLink: (_id: string) => {},
  });
  handlers.current = {
    updateTask: (ev) => {
      const cc = cRef.current;
      const row = view?.rows.find((r) => r.id === ev.id);
      const t = cc?.project.tasks.find((x) => x.id === ev.id);
      if (!cc || !row || !t) return;
      const ch = ev.task;
      const s = cc.schedule.tasks.get(t.id)!;
      const cal = cc.project.calendars.get(t.calendar ?? cc.project.calendar)!;

      if (ch.id !== undefined) {
        // Grid cell edit: SVAR sends the whole row.
        const fields: Record<string, unknown> = {};
        if (ch.text !== undefined && ch.text !== row.text) fields.name = String(ch.text).trim();
        if (ch.dur !== undefined && String(ch.dur) !== row.dur && t.kind !== "summary") fields.duration = String(ch.dur).trim() || null;
        if (ch.progress !== undefined && Number(ch.progress) !== row.progress && t.kind !== "summary")
          fields.progress = Math.max(0, Math.min(100, Math.round(Number.parseFloat(String(ch.progress)) || 0)));
        if (ch.after !== undefined && String(ch.after) !== row.after) fields.after = list(String(ch.after));
        if (Object.keys(fields).length) void applyEdit((e) => e.set(t.id, fields));
        return;
      }
      if (ev.diff) {
        // Chart drag: SVAR sends the original dates plus `diff` in scale units.
        const unit = apiRef.current?.getState()._scales?.lengthUnit ?? "day";
        const shift = (d: Date) =>
          unit === "week" ? addDays(d, 7 * ev.diff!) : unit === "month" ? new Date(d.getFullYear(), d.getMonth() + ev.diff!, d.getDate()) : unit === "hour" ? new Date(d.getTime() + ev.diff! * 36e5) : addDays(d, ev.diff!);
        const round = (m: number) => Math.max(60, Math.round(m / 60) * 60);
        if (ch.start && ch.end) {
          const start = shift(ch.start as Date);
          if (t.manual) return void applyEdit((e) => e.set(t.id, { start: isoDay(start), finish: isoDay(addDays(shift(ch.end as Date), t.kind === "milestone" ? 0 : -1)) }));
          // Milestones drawn at the end of their day keep finishing there.
          const constraint = t.kind === "milestone" && s.start % 1440 >= 720 ? `FNET ${isoDay(addDays(start, -1))}` : `SNET ${isoDay(start)}`;
          return void applyEdit((e) => e.set(t.id, { constraint }));
        }
        if (ch.end && t.kind === "task") {
          const end = dateToMinute(shift(ch.end as Date));
          if (t.manual) return void applyEdit((e) => e.set(t.id, { finish: isoDay(addDays(shift(ch.end as Date), -1)) }));
          const duration = t.duration.elapsed
            ? formatDuration({ minutes: round(end - s.start), elapsed: true }, cc.project)
            : formatDuration({ minutes: round(cal.workBetween(s.start, end)), elapsed: false }, cc.project);
          return void applyEdit((e) => e.set(t.id, { duration }));
        }
        if (ch.start && t.kind === "task") {
          const start = shift(ch.start as Date);
          const from = cal.nextWorking(dateToMinute(start));
          const duration = formatDuration({ minutes: round(cal.workBetween(from, s.finish)), elapsed: false }, cc.project);
          return void applyEdit((e) => e.set(t.id, { duration, constraint: `SNET ${isoDay(start)}` }));
        }
        return;
      }
      if (ch.progress !== undefined && t.kind === "task") {
        const progress = Math.round(Number(ch.progress));
        if (progress !== row.progress) void applyEdit((e) => e.set(t.id, { progress }));
      }
    },
    addLink: (l) => void applyEdit((e) => e.link(String(l.source), String(l.target), linkDepType(l.type))),
    deleteLink: (id) => {
      const [from, to] = id.split(">");
      void applyEdit((e) => e.unlink(from!, to!));
    },
  };

  const init = useCallback((api: IApi) => {
    if (DEBUG) console.log(`[sg] gantt init at ${performance.now().toFixed(0)}ms`);
    if (DEBUG) requestAnimationFrame(() => console.log(`[sg] first gantt frame at ${performance.now().toFixed(0)}ms`));
    apiRef.current = api;
    (window as { __sg?: unknown }).__sg = { api }; // debug/test handle
    requestAnimationFrame(() => setBarsHost(rootRef.current?.querySelector<HTMLElement>(".wx-bars") ?? null));
    api.on("zoom-scale", () => requestAnimationFrame(() => setTick((n) => n + 1)));
    // Open on the project's first week rather than wherever the padded timeline begins.
    requestAnimationFrame(() => {
      const start = cRef.current && dayDate(cRef.current.schedule.start);
      if (start) api.exec("scroll-chart", { date: addDays(start, -2) } as never);
    });
    // Selection drives the details drawer and the task path.
    api.on("select-task", () => {
      const sel = api.getState().selected?.[0];
      setSelectedId(sel === undefined || sel === null ? null : String(sel));
      if (sel !== undefined && sel !== null) requestAnimationFrame(() => revealBar(String(sel)));
    });

    api.intercept("update-task", (ev) => {
      if (ev.eventSource === "engine" || ev.inProgress) return true;
      handlers.current.updateTask(ev as never);
      return false; // the engine decides; its result comes back through the file
    });
    api.intercept("add-link", (ev) => {
      if (ev.eventSource === "engine") return true;
      handlers.current.addLink(ev.link as never);
      return false;
    });
    api.intercept("delete-link", (ev) => {
      if ((ev as { eventSource?: string }).eventSource === "engine") return true;
      handlers.current.deleteLink(String(ev.id));
      return false;
    });
    // Structure changes go through our keyboard commands, never SVAR's own store.
    for (const a of ["add-task", "delete-task", "move-task", "indent-task", "copy-task"] as const) api.intercept(a, () => false);
  }, []);

  // ---- grid editing through SVAR's table API ----
  const EDITABLE = ["text", "dur", "progress", "after"] as const;
  const column = useRef<(typeof EDITABLE)[number]>("text");
  const editCell = useCallback((id: string, typed?: string) => {
    const table = apiRef.current?.getTable() as unknown as { exec: (a: string, p: unknown) => void } | undefined;
    if (!table) return;
    const t = cRef.current?.project.tasks.find((x) => x.id === id);
    const col = t?.kind === "summary" && column.current !== "text" && column.current !== "after" ? "text" : column.current;
    table.exec("open-editor", { id, column: col });
    // Typing replaces the cell, like a spreadsheet. SVAR's editor is a React input: set it the React way.
    requestAnimationFrame(() => {
      const input = rootRef.current?.querySelector<HTMLInputElement>(".wx-grid .wx-editor input, .wx-table .wx-editor input, .wx-editor input");
      if (!input) return;
      input.focus();
      if (typed !== undefined) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, typed);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.setSelectionRange(typed.length, typed.length);
      } else input.select();
    });
  }, []);
  const moveColumn = useCallback((id: string, dir: -1 | 1) => {
    const i = Math.max(0, Math.min(EDITABLE.length - 1, EDITABLE.indexOf(column.current) + dir));
    column.current = EDITABLE[i]!;
    const table = apiRef.current?.getTable() as unknown as { exec: (a: string, p: unknown) => void } | undefined;
    table?.exec("focus-cell", { row: id, column: column.current });
  }, []);
  const clearSelection = useCallback(() => {
    setSelectedId(null);
    setLink(null);
    const api = apiRef.current;
    for (const id of api?.getState().selected ?? []) api?.exec("select-task", { id, toggle: true } as never);
  }, []);
  const selectTask = useCallback((id: string) => apiRef.current?.exec("select-task", { id, show: true }), []);
  /** Scroll the timeline so a task's bar is in view (selecting from the grid only scrolls vertically). */
  const revealBar = useCallback((id: string) => {
    const api = apiRef.current;
    if (!api) return;
    const st = api.getState() as unknown as { scrollLeft: number; _chartWidth?: number; _tasks: { id: unknown; $x?: number; $w?: number }[] };
    const bar = st._tasks.find((t) => String(t.id) === id);
    const width = st._chartWidth ?? 0;
    if (!bar || bar.$x === undefined || !width) return;
    const drawer = 340; // the details drawer covers the right edge
    const visible = bar.$x >= st.scrollLeft && bar.$x + Math.min(bar.$w ?? 0, 200) <= st.scrollLeft + width - drawer;
    if (!visible) api.exec("scroll-chart", { left: Math.max(0, bar.$x - 120) } as never);
  }, []);

  // ---- links: drag to create, click to edit ----
  const linkTasks = useCallback(
    (from: string, to: string, type: DepType, lag?: string) =>
      applyEdit((e, cc) => {
        const existing = cc.project.tasks.find((t) => t.id === to)?.after.find((d) => d.from === from);
        e.link(from, to, type, lag ?? (existing ? lagOf(existing, cc) : ""));
      }),
    [applyEdit],
  );
  useLinkInteractions(rootEl, {
    onCreate: (from, to, type) => void linkTasks(from, to, type),
    onOpen: (from, to, x, y) => setLink({ from, to, x, y }),
    nameOf: (id) => cRef.current?.project.tasks.find((t) => t.id === id)?.name ?? id,
  });

  // ---- export / import ----
  const doExport = useCallback(async (format: ExportFormat) => {
    try {
      const w = await downloadExport(format);
      const f = EXPORT_FORMATS.find((x) => x.id === format)!;
      setNotice({ title: `Exported ${f.label}`, lines: [`Opens in ${f.apps}.`, ...w] });
    } catch (err) {
      setToast((err as Error).message);
    }
  }, []);
  const doImport = useCallback(async (file: File) => {
    const res = await fetch("/api/import", { method: "POST", headers: { "x-filename": encodeURIComponent(file.name) }, body: await file.arrayBuffer() });
    const data = (await res.json()) as { error?: string; warnings?: string[]; tasks?: number; format?: string; flavor?: string };
    if (!res.ok) return setToast(`Couldn't import ${file.name}: ${data.error}`);
    const kind = data.format === "mspdi" ? "Microsoft Project XML" : `${data.flavor && data.flavor !== "generic" ? `${data.flavor[0]!.toUpperCase()}${data.flavor.slice(1)} ` : ""}${data.format?.toUpperCase()}`;
    setNotice({ title: `Imported ${data.tasks} tasks from ${file.name} (${kind})`, lines: ["It's a proposal: review the ghost bars, then Accept (⌘↵) or Reject (⌘⌫).", ...(data.warnings ?? [])] });
  }, []);
  useEffect(() => {
    // Drop a file anywhere to import it.
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      setDropping(true);
    };
    const leave = (e: DragEvent) => !e.relatedTarget && setDropping(false);
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      setDropping(false);
      void doImport(e.dataTransfer.files[0]!);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [doImport]);

  // ---- keyboard ----
  const toggleTheme = useCallback(() => setTheme((t) => (t === "dark" ? "light" : "dark")), []);
  const doAccept = useCallback(async () => {
    const r = await accept();
    if (!r.ok) setToast(r.error ?? "could not accept");
  }, [accept]);
  const doReject = useCallback(async () => {
    const r = await reject();
    if (!r.ok) setToast(r.error ?? "could not reject");
  }, [reject]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "k") return void (e.preventDefault(), setPalette((p) => ({ open: !p.open, mode: "commands" })));
      if (palette.open || overlayOpen.current) return; // popovers and menus own the keyboard while open
      if (mod && e.key === "Enter" && pending) return void (e.preventDefault(), doAccept());
      if (mod && e.key === "Backspace" && pending) return void (e.preventDefault(), doReject());
      if (isTyping(e)) return;
      if (mod && e.key.toLowerCase() === "z") return void (e.preventDefault(), history(e.shiftKey ? "redo" : "undo"));
      if (mod && e.key.toLowerCase() === "y") return void (e.preventDefault(), history("redo"));
      if (e.altKey && e.key === "ArrowUp") return void (e.preventDefault(), ops.shift(-1));
      if (e.altKey && e.key === "ArrowDown") return void (e.preventDefault(), ops.shift(1));
      if (mod || e.altKey) return;
      if (e.key === "Escape") {
        if (problemsOpen) return void (e.preventDefault(), setProblemsOpen(false));
        if (selectedId) return void (e.preventDefault(), clearSelection());
      }
      const sel = selected();
      // Spreadsheet keys on the grid: Enter/F2 edit the focused cell, typing replaces it, ←/→ pick the column.
      if (sel && (e.key === "Enter" || e.key === "F2")) return void (e.preventDefault(), editCell(sel.id));
      if (sel && (e.key === "ArrowLeft" || e.key === "ArrowRight")) return void (e.preventDefault(), moveColumn(sel.id, e.key === "ArrowLeft" ? -1 : 1));
      if (sel && e.key.length === 1 && !/[\s]/.test(e.key) && !"ncsp1234".includes(e.key)) return void (e.preventDefault(), editCell(sel.id, e.key));
      if (e.key === "Tab" && selected()) return void (e.preventDefault(), e.shiftKey ? ops.outdent() : ops.indent());
      if ((e.key === "Delete" || e.key === "Backspace") && selected()) return void (e.preventDefault(), ops.remove());
      if (e.key === "n") return void (e.preventDefault(), openNewTask());
      if (e.key >= "1" && e.key <= "4") return setZoom(Number(e.key) - 1);
      if (e.key === "c") return setShowCritical((v) => !v);
      if (e.key === "s") return setShowSlack((v) => !v);
      if (e.key === "p") return setShowPath((v) => !v);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [palette.open, pending, doAccept, doReject, history, ops, selectedId, problemsOpen, editCell, moveColumn, clearSelection, openNewTask]);

  // ---- palette ----
  const actions: PaletteAction[] = useMemo(() => {
    const a: PaletteAction[] = [
      { id: "new", group: "Tasks", label: "New task…", hint: "N", run: () => setTimeout(() => openNewTask()) },
      { id: "indent", group: "Tasks", label: "Indent selected task", hint: "Tab", run: ops.indent },
      { id: "outdent", group: "Tasks", label: "Outdent selected task", hint: "⇧Tab", run: ops.outdent },
      { id: "up", group: "Tasks", label: "Move selected task up", hint: "⌥↑", run: () => ops.shift(-1) },
      { id: "down", group: "Tasks", label: "Move selected task down", hint: "⌥↓", run: () => ops.shift(1) },
      { id: "delete", group: "Tasks", label: "Delete selected task", hint: "⌫", run: ops.remove },
      { id: "undo", group: "Edit", label: "Undo", hint: "⌘Z", run: () => history("undo") },
      { id: "redo", group: "Edit", label: "Redo", hint: "⇧⌘Z", run: () => history("redo") },
      ...ZOOM.map((z, i) => ({ id: `zoom-${z.name}`, group: "View", label: `Zoom to ${z.name.toLowerCase()}s`, hint: String(i + 1), run: () => setZoom(i) })),
      { id: "crit", group: "View", label: showCritical ? "Hide critical path" : "Show critical path", hint: "C", run: () => setShowCritical((v) => !v) },
      { id: "slack", group: "View", label: showSlack ? "Hide slack" : "Show slack", hint: "S", run: () => setShowSlack((v) => !v) },
      { id: "path", group: "View", label: showPath ? "Hide task path for the selected task" : "Show task path for the selected task", hint: "P", run: () => setShowPath((v) => !v) },
      { id: "theme", group: "View", label: theme === "dark" ? "Switch to light theme" : "Switch to dark theme", run: toggleTheme },
      { id: "import", group: "Import / export", label: "Import a file… (MS Project XML, CSV, Excel)", run: () => fileInput.current?.click() },
      ...EXPORT_FORMATS.map((f) => ({ id: `export-${f.id}`, group: "Import / export", label: `Export as ${f.label}`, hint: `.${f.ext}`, keywords: f.apps.split(/[,:]\s*/), run: () => void doExport(f.id) })),
    ];
    if (pending) {
      a.unshift({ id: "accept", group: "Proposal", label: "Accept proposal", hint: "⌘↵", run: doAccept });
      a.splice(1, 0, { id: "reject", group: "Proposal", label: "Reject proposal", hint: "⌘⌫", run: doReject });
    }
    for (const t of c?.project.tasks.slice(0, 500) ?? [])
      a.push({ id: `go-${t.id}`, group: "Go to task", label: t.name, hint: t.id, keywords: [t.id], run: () => selectTask(t.id) });
    return a;
  }, [c, ops, history, showCritical, showSlack, showPath, theme, toggleTheme, pending, doAccept, doReject, doExport]);

  const highlightTime = useCallback(
    (d: Date, unit: "day" | "hour") => (zoom === 0 && unit === "day" && (d.getDay() === 0 || d.getDay() === 6) ? "wx-weekend" : ""),
    [zoom],
  );
  const zoomConfig = useMemo(() => ({ level: zoom, levels: zoomLevels }), [zoom]);
  // Fixed timeline bounds (padded, rounded to months): letting SVAR refit after every task update is quadratic.
  const bounds = useMemo(() => {
    if (!c) return null;
    const s = dayDate(c.schedule.start);
    const f = dayDate(c.schedule.finish);
    return { start: new Date(s.getFullYear(), s.getMonth() - 1, 1), end: new Date(f.getFullYear(), f.getMonth() + 2, 1) };
  }, [c?.schedule.start, c?.schedule.finish]);

  // ---- render ----
  const leaves = c?.project.tasks.filter((t) => t.kind !== "summary") ?? [];
  const crit = c ? leaves.filter((t) => t.kind === "task" && c.schedule.tasks.get(t.id)!.critical).length : 0;
  const ThemeWrap = theme === "dark" ? WillowDark : Willow;

  return (
    <div
      ref={(el) => {
        rootRef.current = el;
        if (el !== rootEl) setRootEl(el);
      }}
      className={`sg ${theme}` + (showCritical ? "" : " hide-critical") + (showSlack ? "" : " hide-slack") + (pathCss ? " has-path" : "")}
    >
      {pathCss ? <style>{pathCss}</style> : null}
      <input ref={fileInput} type="file" hidden accept=".xml,.csv,.xlsx,.tsv,.txt" onChange={(e) => (e.target.files?.[0] && void doImport(e.target.files[0]), (e.target.value = ""))} />
      <header className="sg-top">
        <div className="sg-brand">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
            <rect x="1" y="2.5" width="8" height="2.5" rx="1.25" fill="currentColor" />
            <rect x="5" y="6.75" width="9" height="2.5" rx="1.25" fill="currentColor" opacity=".7" />
            <rect x="3" y="11" width="6" height="2.5" rx="1.25" fill="currentColor" opacity=".45" />
          </svg>
          <span>SimpleGantt</span>
        </div>
        <span className="sg-sep">/</span>
        <span className="sg-project">{c?.project.name ?? state?.file ?? "…"}</span>
        {c ? (
          <span className="sg-meta">
            {leaves.length} tasks · finishes {fmtDay(c.schedule.finish)} · {crit} critical
          </span>
        ) : null}
        {!connected && state ? <span className="sg-pill is-warn">Reconnecting…</span> : null}
        <div className="sg-spacer" />
        <button className="sg-btn primary sg-new-task" disabled={!c || !!errors.length || !connected} onClick={() => openNewTask(null)} title="Create a top-level task">
          <span aria-hidden="true">+</span> New task
        </button>
        {warnings.length ? (
          <button className="sg-chip" aria-expanded={problemsOpen} onClick={() => setProblemsOpen((o) => !o)}>
            <span className="sg-swatch is-warn" />
            {warnings.length} warning{warnings.length > 1 ? "s" : ""}
          </button>
        ) : null}
        <div className="sg-seg" role="group" aria-label="Zoom">
          {ZOOM.map((z, i) => (
            <button key={z.name} aria-pressed={zoom === i} onClick={() => setZoom(i)}>
              {z.name}
            </button>
          ))}
        </div>
        <button className="sg-chip" aria-pressed={showCritical} onClick={() => setShowCritical((v) => !v)}>
          <span className="sg-swatch is-critical" />
          Critical
        </button>
        <button className="sg-chip" aria-pressed={showSlack} onClick={() => setShowSlack((v) => !v)}>
          <span className="sg-swatch is-slack" />
          Slack
        </button>
        <div className="sg-menu-anchor">
          <button className="sg-chip sg-export-btn" aria-expanded={menuOpen} onClick={() => setMenuOpen((o) => !o)} title="Export to MS Project, Jira, Excel… or import a file">
            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden>
              <path d="M8 2v8M4.5 6.5 8 10l3.5-3.5M3 13h10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Export
          </button>
          <ExportMenu open={menuOpen} onClose={() => setMenuOpen(false)} onExport={(f) => void doExport(f)} onImport={() => fileInput.current?.click()} />
        </div>
        <button className="sg-cmdk" onClick={() => setPalette({ open: true, mode: "commands" })}>
          <span>Command</span>
          <kbd>⌘K</kbd>
        </button>
        <button className="sg-icon" onClick={toggleTheme} aria-label="Toggle theme" title="Toggle theme">
          {theme === "dark" ? (
            <svg width="14" height="14" viewBox="0 0 16 16">
              <circle cx="8" cy="8" r="3.2" fill="currentColor" />
              <g stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
                {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => (
                  <line key={a} x1="8" y1="1.6" x2="8" y2="3" transform={`rotate(${a} 8 8)`} />
                ))}
              </g>
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 16 16">
              <path d="M13.5 9.6A5.6 5.6 0 0 1 6.4 2.5a5.6 5.6 0 1 0 7.1 7.1Z" fill="currentColor" />
            </svg>
          )}
        </button>
      </header>

      {errors.length ? (
        <div className="sg-banner" role="alert">
          <strong>{state?.file} has {errors.length} error{errors.length > 1 ? "s" : ""}</strong>
          <span>{c ? "showing the last valid plan; editing is paused until it's fixed" : "nothing to show until it's fixed"}</span>
          <ul>
            {errors.slice(0, 3).map((d, i) => (
              <li key={i}>
                {d.line ? <code>line {d.line}</code> : null} {d.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {problemsOpen && warnings.length ? (
        <div className="sg-popover" role="dialog" aria-label="Warnings">
          {warnings.map((w, i) => (
            <div key={i} className="sg-popover-row">
              {w.message}
            </div>
          ))}
        </div>
      ) : null}

      {c ? (
        <div className="sg-filterBar">
          {(["all", "critical", "late"] as const).map((f) => {
            const leaves = rawView?.rows.filter((r) => r.type !== "summary") ?? [];
            const count = f === "all" ? leaves.length : f === "critical" ? leaves.filter((r) => r.isCritical).length : leaves.filter((r) => r.late).length;
            return (
              <button
                key={f}
                className={"sg-filterChip" + (filter === f ? " is-active" : "")}
                aria-pressed={filter === f}
                onClick={() => setFilter(f)}
                title={f === "late" ? "Negative slack: these tasks make a deadline or constraint impossible" : undefined}
              >
                {f === "all" ? "All" : f === "critical" ? "Critical" : "Late"} <span className="sg-count">{count}</span>
              </button>
            );
          })}
          {selectedId && showPath ? (
            <span className="sg-legend" title="Task path (P to toggle)">
              <span className="sg-legend-item is-driving">Driving</span>
              <span className="sg-legend-item is-pred">Waits on</span>
              <span className="sg-legend-item is-succ">Blocks</span>
            </span>
          ) : (
            <span className="sg-hints">
              <kbd>Enter</kbd> edit · <kbd>←→</kbd> column · <kbd>Tab</kbd> indent · drag a row to reorder · drag a bar's dot to link · click an arrow to edit it
            </span>
          )}
        </div>
      ) : null}
      <div className="sg-gantt">
        {ganttData ? (
          <ThemeWrap fonts={false}>
            <Gantt
              init={init}
              tasks={ganttData.tasks}
              links={ganttData.links}
              columns={gridColumns as never}
              gridWidth={574}
              cellHeight={34}
              scaleHeight={30}
              zoom={zoomConfig}
              autoScale={false}
              {...(bounds && { start: bounds.start, end: bounds.end })}
              taskTemplate={TaskBar}
              highlightTime={highlightTime}
            />
          </ThemeWrap>
        ) : (
          <div className="sg-empty">{state ? (errors.length ? "" : "Loading…") : "Connecting…"}</div>
        )}
        {ganttData && !ganttData.tasks.length ? (
          <div className="sg-empty">
            No tasks yet. <button className="sg-btn primary" onClick={() => openNewTask(null)}>+ New task</button>
          </div>
        ) : null}
        <TodayLine api={apiRef.current} host={barsHost} tick={tick + zoom} />
        {selectedId && c ? (
          <DetailDrawer
            c={c}
            taskId={selectedId}
            onClose={clearSelection}
            onSave={(id, fields) => void applyEdit((e) => e.set(id, fields))}
            onJump={selectTask}
            onLink={(from, to, type, lag) => void linkTasks(from, to, type, lag)}
            onUnlink={(from, to) => void applyEdit((e) => e.unlink(from, to))}
          />
        ) : null}
      </div>

      {pending && diff && c ? (
        <div className="sg-toast" data-testid="proposal" role="status">
          <span className="sg-dot" />
          <strong>Proposed changes</strong>
          <span className="sg-toast-impact">{summarizeDiff(diff, c.project.hoursPerDay * 60)}</span>
          <button className="sg-btn" onClick={doReject}>
            Reject <kbd>⌘⌫</kbd>
          </button>
          <button className="sg-btn primary" onClick={doAccept}>
            Accept <kbd>⌘↵</kbd>
          </button>
        </div>
      ) : null}

      {toast ? (
        <div className="sg-note" role="alert" onClick={() => setToast(null)}>
          {toast}
        </div>
      ) : null}

      {link && c ? (
        <LinkPopover
          c={c}
          link={link}
          onClose={() => setLink(null)}
          onSelect={(id) => (setLink(null), selectTask(id))}
          onChange={(type, lag) => void linkTasks(link.from, link.to, type, lag)}
          onDelete={() => (setLink(null), void applyEdit((e) => e.unlink(link.from, link.to)))}
        />
      ) : null}

      {notice ? (
        <div className="sg-notice" role="status" onClick={() => setNotice(null)}>
          <strong>{notice.title}</strong>
          {notice.lines.map((l, i) => (
            <span key={i}>{l}</span>
          ))}
        </div>
      ) : null}

      {dropping ? (
        <div className="sg-drop">
          <div>
            <strong>Drop to import</strong>
            <span>Microsoft Project XML, or CSV / Excel from Jira, Asana, Wrike, TeamGantt, Smartsheet, MS Project. It arrives as a proposal you can accept or reject.</span>
          </div>
        </div>
      ) : null}

      <Palette
        open={palette.open}
        mode={palette.mode}
        onOpenChange={(open) => setPalette((p) => ({ ...p, open }))}
        actions={actions}
        onCreate={(name) => void ops.addTask(name)}
        container={rootRef.current}
      />
    </div>
  );
}
