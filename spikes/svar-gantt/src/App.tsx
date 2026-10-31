import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Gantt, Willow, WillowDark } from "@svar-ui/react-gantt";
import type { IApi, ITask } from "@svar-ui/react-gantt";
import "@svar-ui/react-gantt/all.css";
import "@fontsource-variable/inter";
import "@fontsource-variable/geist-mono";
import "./theme.css";
import "./App.css";
import { generate, schedule, type MTask, type Sched } from "./engine";
import { demoProject, demoProposal } from "./demo";
import { Palette, type PaletteAction } from "./Palette";

const params = new URLSearchParams(location.search);
const N = Number(params.get("n") ?? 0); // 0 = realistic demo project
const PUSH = params.get("push") ?? "exec"; // "exec" = patch changed tasks; "props" = new tasks array
const DEBUG = params.has("debug");
const T0 = performance.now();

const BASE = new Date(2026, 9, 26); // Mon Oct 26 2026
const day = (i: number) => new Date(BASE.getFullYear(), BASE.getMonth(), BASE.getDate() + i);
const dayIndex = (d: Date) => Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(2026, 9, 26)) / 864e5);
const TODAY = new Date();
const fmt = (d?: Date) => (d ? d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");

function storedTheme(): "dark" | "light" {
  const p = params.get("theme");
  if (p === "dark" || p === "light") return p;
  try {
    const s = localStorage.getItem("sg-theme");
    if (s === "dark" || s === "light") return s;
  } catch { /* storage unavailable */ }
  return "dark";
}

declare global {
  interface Window {
    spike: { api?: IApi; stats: Record<string, number>; simulate?: () => void; accept?: () => void; reject?: () => void };
  }
}
window.spike = { stats: {} };

const monthYear = (d: Date) => d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
const ZOOM = [
  { name: "Day", minCellWidth: 28, maxCellWidth: 64, scales: [
    { unit: "month", step: 1, format: monthYear },
    { unit: "day", step: 1, format: (d: Date) => String(d.getDate()) },
  ] },
  { name: "Week", minCellWidth: 72, maxCellWidth: 180, scales: [
    { unit: "month", step: 1, format: monthYear },
    { unit: "week", step: 1, format: (d: Date) => fmt(d) },
  ] },
  { name: "Month", minCellWidth: 90, maxCellWidth: 260, scales: [
    { unit: "year", step: 1, format: (d: Date) => String(d.getFullYear()) },
    { unit: "month", step: 1, format: (d: Date) => d.toLocaleDateString("en-US", { month: "short" }) },
  ] },
  { name: "Quarter", minCellWidth: 90, maxCellWidth: 260, scales: [
    { unit: "year", step: 1, format: (d: Date) => String(d.getFullYear()) },
    { unit: "quarter", step: 1, format: (d: Date) => `Q${Math.floor(d.getMonth() / 3) + 1}` },
  ] },
];
const zoomLevels = ZOOM.map(({ name: _name, ...l }) => l);

function toSvar(tasks: MTask[], sched: Map<string, Sched>, accepted: Map<string, Sched> | null) {
  return tasks.map((t) => {
    const s = sched.get(t.id)!;
    const a = accepted?.get(t.id);
    const moved = a && (a.es !== s.es || a.ef !== s.ef);
    const out: ITask = {
      id: t.id,
      text: t.text,
      type: t.type,
      start: day(s.es),
      end: t.type === "milestone" ? day(s.es) : day(s.ef),
      duration: t.dur,
      open: true,
      progress: t.progress ?? 0,
      dur: t.type === "summary" ? "" : `${t.dur}d`,
      preds: t.preds.join(", "),
      slackDays: s.slack,
      isCritical: s.critical && t.type !== "summary",
      ghostStart: moved ? a.es : null,
      ghostEnd: moved ? a.ef : null,
      newCritical: !!(a && s.critical && !a.critical && t.type !== "summary"),
    };
    if (t.parent) out.parent = t.parent;
    return out;
  });
}

function toLinks(tasks: MTask[]) {
  return tasks.flatMap((t) => t.preds.map((p) => ({ id: `${p}>${t.id}`, source: p, target: t.id, type: "e2s" as const })));
}

// Pixels per day at the current zoom. Each bar measures its own; milestones fall back to the last measured.
// (Linear in days, so a few px off at month/quarter zoom; the real build should use SVAR's scale diff.)
let pxPerDay = 32;
const measurePxPerDay = (t: ITask) => {
  const days = dayIndex(t.end!) - dayIndex(t.start!);
  return days > 0 && t.$w ? t.$w / days : null;
};

function TaskTemplate({ data }: { data: ITask }) {
  const own = data.type === "milestone" ? null : measurePxPerDay(data);
  if (own) pxPerDay = own;
  const px = own ?? pxPerDay;
  const startIdx = dayIndex(data.start!);
  const ghost =
    data.ghostStart != null && data.type !== "summary" ? (
      <div
        className={"sg-ghost" + (data.type === "milestone" ? " is-milestone" : "")}
        style={{
          left: (data.ghostStart - startIdx) * px,
          width: Math.max((data.ghostEnd - data.ghostStart) * px, 0),
        }}
      />
    ) : null;

  if (data.type === "milestone")
    return <>{ghost}<span className={"sg-label is-ms" + (data.isCritical ? " is-critical" : "")}>{data.text}</span></>;
  if (data.type === "summary")
    return <>{ghost}<div className="sg-summary" /></>;

  const inside = (data.$w ?? 0) >= (data.text ?? "").length * 6.4 + 22;
  return (
    <>
      {ghost}
      <div className={"sg-fill" + (data.isCritical ? " is-critical" : "") + (data.newCritical ? " is-new-critical" : "")}>
        <div className="sg-progress" style={{ width: `${data.progress ?? 0}%` }} />
        {inside ? <span className="sg-in">{data.text}</span> : null}
      </div>
      {data.slackDays > 0 ? <div className="sg-slack" style={{ width: data.slackDays * px }} /> : null}
      {inside ? null : <span className="sg-label">{data.text}</span>}
    </>
  );
}

const columns = [
  { id: "text", header: "Task", flexgrow: 1, editor: "text" },
  { id: "start", header: "Start", width: 66, align: "right" as const, template: (v: Date) => fmt(v) },
  { id: "dur", header: "Dur", width: 54, align: "right" as const, editor: "text" },
  { id: "progress", header: "%", width: 52, align: "right" as const, editor: "text", template: (v: number) => (v ? `${v}%` : "") },
  { id: "preds", header: "After", width: 124, editor: "text" },
];

function TodayLine({ host, tick }: { host: HTMLElement | null; tick: number }) {
  const api = window.spike.api;
  if (!host || !api) return null;
  void tick;
  const ref = api.getState()._tasks.find((t) => t.type === "task" && typeof t.$x === "number" && measurePxPerDay(t));
  if (!ref) return null;
  const x = ref.$x + (dayIndex(TODAY) - dayIndex(ref.start!)) * measurePxPerDay(ref)!;
  return createPortal(<div className="sg-today" style={{ left: x }}><span>Today</span></div>, host);
}

const Logo = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
    <rect x="1" y="2.5" width="8" height="2.5" rx="1.25" fill="currentColor" />
    <rect x="5" y="6.75" width="9" height="2.5" rx="1.25" fill="currentColor" opacity=".7" />
    <rect x="3" y="11" width="6" height="2.5" rx="1.25" fill="currentColor" opacity=".45" />
  </svg>
);

const isTyping = (e: KeyboardEvent) => {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
};

export default function App() {
  const [model, setModel] = useState<MTask[]>(() => (N > 0 ? generate(N) : demoProject));
  const [acceptedModel, setAcceptedModel] = useState<MTask[]>(model);
  const [theme, setTheme] = useState(storedTheme);
  const [zoom, setZoom] = useState(0);
  const [showCritical, setShowCritical] = useState(true);
  const [showSlack, setShowSlack] = useState(true);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [stats, setStats] = useState<Record<string, number>>({});
  const [barsHost, setBarsHost] = useState<HTMLElement | null>(null);
  const [tick, setTick] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<IApi | null>(null);
  const editStart = useRef<number | null>(null);
  const modelRef = useRef(model);
  modelRef.current = model;

  useEffect(() => {
    try { localStorage.setItem("sg-theme", theme); } catch { /* storage unavailable */ }
  }, [theme]);

  const engineMs = useRef(0);
  const sched = useMemo(() => {
    const t = performance.now();
    const s = schedule(model);
    engineMs.current = performance.now() - t;
    return s;
  }, [model]);
  const acceptedSched = useMemo(() => schedule(acceptedModel), [acceptedModel]);
  const pending = model !== acceptedModel;

  const svarTasks = useMemo(() => toSvar(model, sched, pending ? acceptedSched : null), [model, sched, pending, acceptedSched]);
  const svarLinks = useMemo(() => toLinks(model), [model]);
  const [initialTasks] = useState(svarTasks);
  const [initialLinks] = useState(svarLinks);
  const prevTasks = useRef(svarTasks);
  const prevLinks = useRef(svarLinks);

  const commitUserEdit = useCallback(
    (next: MTask[]) => {
      try {
        schedule(next);
      } catch (e) {
        console.warn("rejected edit:", e);
        return;
      }
      editStart.current = performance.now();
      setModel(next);
      if (!pending) setAcceptedModel(next); // UI edits are accepted immediately
    },
    [pending],
  );
  const commitRef = useRef(commitUserEdit);
  commitRef.current = commitUserEdit;

  useLayoutEffect(() => {
    const api = apiRef.current;
    if (PUSH === "exec" && api && prevTasks.current !== svarTasks) {
      const prevById = new Map(prevTasks.current.map((t) => [t.id, t]));
      for (const t of svarTasks) {
        const p = prevById.get(t.id);
        if (!p) continue;
        if (
          +p.start! !== +t.start! || +p.end! !== +t.end! || p.text !== t.text || p.dur !== t.dur || p.preds !== t.preds ||
          p.progress !== t.progress || p.slackDays !== t.slackDays || p.isCritical !== t.isCritical ||
          p.ghostStart !== t.ghostStart || p.ghostEnd !== t.ghostEnd || p.newCritical !== t.newCritical
        ) {
          const { id, ...rest } = t;
          api.exec("update-task", { id: id!, task: rest, eventSource: "engine", skipUndo: true });
        }
      }
      const prevL = new Set(prevLinks.current.map((l) => l.id));
      const nextL = new Set(svarLinks.map((l) => l.id));
      for (const l of svarLinks) if (!prevL.has(l.id)) api.exec("add-link", { id: l.id, link: l, eventSource: "engine" });
      for (const l of prevLinks.current) if (!nextL.has(l.id)) api.exec("delete-link", { id: l.id, eventSource: "engine" } as never);
    }
    prevTasks.current = svarTasks;
    prevLinks.current = svarLinks;
    setTick((n) => n + 1);
    if (editStart.current != null) {
      const t = editStart.current;
      editStart.current = null;
      requestAnimationFrame(() => {
        const s = { engineMs: engineMs.current, editToPaintMs: performance.now() - t };
        window.spike.stats = { ...window.spike.stats, ...s };
        setStats((o) => ({ ...o, ...s }));
      });
    }
  }, [svarTasks, svarLinks]);

  const init = useCallback((api: IApi) => {
    apiRef.current = api;
    window.spike.api = api;
    requestAnimationFrame(() => {
      const s = { initialRenderMs: performance.now() - T0, engineMs: engineMs.current };
      window.spike.stats = { ...window.spike.stats, ...s };
      setStats((o) => ({ ...o, ...s }));
      setBarsHost(rootRef.current?.querySelector<HTMLElement>(".wx-bars") ?? null);
    });
    api.on("zoom-scale", () => requestAnimationFrame(() => setTick((n) => n + 1)));

    api.intercept("update-task", (ev) => {
      if (ev.eventSource === "engine" || ev.inProgress) return true;
      const cur = modelRef.current;
      const t = cur.find((x) => x.id === ev.id);
      if (!t) return true;
      const ch = ev.task;
      const next = { ...t };
      if (ch.text !== undefined) next.text = ch.text;
      if (ch.dur !== undefined) next.dur = Math.max(0, parseInt(String(ch.dur), 10) || 0);
      if (ch.progress !== undefined) next.progress = Math.min(100, Math.max(0, Math.round(Number.parseFloat(String(ch.progress)) || 0)));
      if (ch.preds !== undefined)
        next.preds = String(ch.preds).split(/[\s,]+/).filter((p) => p && p !== t.id && cur.some((x) => x.id === p));
      // Grid edits send the whole row (with `id`); chart drags send only the dates that moved
      // as their *original* values plus `diff` (in scale length units).
      const isRowEdit = ch.id !== undefined;
      if (!isRowEdit && ev.diff && t.type !== "summary") {
        const es = schedule(cur).get(t.id)!.es;
        if (ch.start) {
          next.snet = dayIndex(ch.start) + ev.diff; // a drag pins the start, like MS Project's SNET
          if (ch.end === undefined && t.type === "task") next.dur = Math.max(1, t.dur - ev.diff); // left-edge resize
        } else if (ch.end && t.type === "task") {
          next.dur = Math.max(1, dayIndex(ch.end) + ev.diff - es); // right-edge resize
        }
      }
      commitRef.current(cur.map((x) => (x.id === t.id ? next : x)));
      return false; // the engine decides; we push its result back
    });
    api.intercept("add-link", (ev) => {
      if (ev.eventSource === "engine") return true;
      const { source, target, type } = ev.link;
      if (type !== "e2s") return false; // spike engine only knows FS
      const cur = modelRef.current;
      commitRef.current(cur.map((x) => (x.id === target ? { ...x, preds: [...x.preds, String(source)] } : x)));
      return false;
    });
    api.intercept("delete-link", (ev) => {
      if (ev.eventSource === "engine") return true;
      const [source, target] = String(ev.id).split(">");
      const cur = modelRef.current;
      commitRef.current(cur.map((x) => (x.id === target ? { ...x, preds: x.preds.filter((p) => p !== source) } : x)));
      return false;
    });
  }, []);

  const simulate = useCallback(() => {
    editStart.current = performance.now();
    if (N > 0) {
      const crit = model.filter((t) => t.type === "task" && sched.get(t.id)!.critical);
      const pick = new Set([crit[2]?.id, crit[Math.floor(crit.length / 2)]?.id]);
      setModel(model.map((t) => (pick.has(t.id) ? { ...t, dur: t.dur + 3 } : t)));
    } else {
      setModel(model.map((t) => (demoProposal[t.id] ? { ...t, ...demoProposal[t.id] } : t)));
    }
  }, [model, sched]);
  const accept = useCallback(() => setAcceptedModel(model), [model]);
  const reject = useCallback(() => {
    editStart.current = performance.now();
    setModel(acceptedModel);
  }, [acceptedModel]);
  window.spike.simulate = simulate;
  window.spike.accept = accept;
  window.spike.reject = reject;

  const summary = useMemo(() => {
    let finish = 0, crit = 0, leaves = 0;
    for (const t of model) {
      if (t.type === "summary") continue;
      leaves++;
      const s = sched.get(t.id)!;
      finish = Math.max(finish, s.ef);
      if (s.critical && t.type === "task") crit++;
    }
    return { finish, crit, leaves };
  }, [model, sched]);

  const impact = useMemo(() => {
    if (!pending) return null;
    let endThen = 0, moved = 0, newCrit = 0;
    for (const [id, s] of sched) {
      const a = acceptedSched.get(id);
      if (!a) continue;
      endThen = Math.max(endThen, a.ef);
      if (a.es !== s.es || a.ef !== s.ef) moved++;
      if (s.critical && !a.critical && model.find((t) => t.id === id)?.type === "task") newCrit++;
    }
    const d = summary.finish - endThen;
    return { finish: `${d > 0 ? "+" : ""}${d}d`, moved, newCrit };
  }, [pending, sched, acceptedSched, summary.finish, model]);

  const toggleTheme = useCallback(() => setTheme((t) => (t === "dark" ? "light" : "dark")), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      if (pending && (e.metaKey || e.ctrlKey) && e.key === "Enter") return void (e.preventDefault(), accept());
      if (pending && (e.metaKey || e.ctrlKey) && e.key === "Backspace") return void (e.preventDefault(), reject());
      if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey || paletteOpen) return;
      if (e.key >= "1" && e.key <= "4") setZoom(Number(e.key) - 1);
      else if (e.key === "c") setShowCritical((v) => !v);
      else if (e.key === "s") setShowSlack((v) => !v);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pending, accept, reject, paletteOpen]);

  const actions: PaletteAction[] = useMemo(() => {
    const a: PaletteAction[] = [
      ...ZOOM.map((z, i) => ({ id: `zoom-${z.name}`, group: "View", label: `Zoom to ${z.name.toLowerCase()}s`, hint: String(i + 1), run: () => setZoom(i) })),
      { id: "crit", group: "View", label: showCritical ? "Hide critical path" : "Show critical path", hint: "C", run: () => setShowCritical((v) => !v) },
      { id: "slack", group: "View", label: showSlack ? "Hide slack" : "Show slack", hint: "S", run: () => setShowSlack((v) => !v) },
      { id: "theme", group: "View", label: theme === "dark" ? "Switch to light theme" : "Switch to dark theme", run: toggleTheme },
    ];
    if (pending) {
      a.push({ id: "accept", group: "Proposal", label: "Accept proposal", hint: "⌘↵", run: accept });
      a.push({ id: "reject", group: "Proposal", label: "Reject proposal", hint: "⌘⌫", run: reject });
    } else {
      a.push({ id: "simulate", group: "Proposal", label: "Simulate an agent proposal", run: simulate });
    }
    for (const t of model.slice(0, 200))
      if (t.type !== "summary")
        a.push({
          id: `go-${t.id}`, group: "Go to task", label: t.text, hint: t.id, keywords: [t.id],
          run: () => apiRef.current?.exec("select-task", { id: t.id, show: true }),
        });
    return a;
  }, [model, showCritical, showSlack, theme, pending, accept, reject, simulate, toggleTheme]);

  const highlightTime = useCallback(
    (d: Date, unit: "day" | "hour") => (zoom === 0 && unit === "day" && (d.getDay() === 0 || d.getDay() === 6) ? "wx-weekend" : ""),
    [zoom],
  );
  const zoomConfig = useMemo(() => ({ level: zoom, levels: zoomLevels }), [zoom]);
  // SVAR lays out the new scale after our render; re-place the today line once it has.
  useEffect(() => {
    let r = requestAnimationFrame(() => (r = requestAnimationFrame(() => setTick((n) => n + 1))));
    return () => cancelAnimationFrame(r);
  }, [zoom]);

  const Theme = theme === "dark" ? WillowDark : Willow;
  return (
    <div
      ref={rootRef}
      className={`sg ${theme}` + (showCritical ? "" : " hide-critical") + (showSlack ? "" : " hide-slack")}
    >
      <header className="sg-top">
        <div className="sg-brand"><Logo /><span>SimpleGantt</span></div>
        <span className="sg-sep">/</span>
        <span className="sg-project">{N > 0 ? `Generated · ${N} tasks` : "Website relaunch"}</span>
        <span className="sg-meta">
          {summary.leaves} tasks · finishes {fmt(day(summary.finish))} · {summary.crit} critical
        </span>
        <div className="sg-spacer" />
        <div className="sg-seg" role="group" aria-label="Zoom">
          {ZOOM.map((z, i) => (
            <button key={z.name} aria-pressed={zoom === i} onClick={() => setZoom(i)}>{z.name}</button>
          ))}
        </div>
        <button className="sg-chip" aria-pressed={showCritical} onClick={() => setShowCritical((v) => !v)}>
          <span className="sg-swatch is-critical" />Critical
        </button>
        <button className="sg-chip" aria-pressed={showSlack} onClick={() => setShowSlack((v) => !v)}>
          <span className="sg-swatch is-slack" />Slack
        </button>
        <button className="sg-cmdk" onClick={() => setPaletteOpen(true)}>
          <span>Command</span><kbd>⌘K</kbd>
        </button>
        <button className="sg-icon" onClick={toggleTheme} aria-label="Toggle theme" title="Toggle theme">
          {theme === "dark" ? (
            <svg width="14" height="14" viewBox="0 0 16 16"><circle cx="8" cy="8" r="3.2" fill="currentColor" /><g stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">{[0, 45, 90, 135, 180, 225, 270, 315].map((a) => <line key={a} x1="8" y1="1.6" x2="8" y2="3" transform={`rotate(${a} 8 8)`} />)}</g></svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 16 16"><path d="M13.5 9.6A5.6 5.6 0 0 1 6.4 2.5a5.6 5.6 0 1 0 7.1 7.1Z" fill="currentColor" /></svg>
          )}
        </button>
      </header>

      <div className="sg-gantt">
        <Theme fonts={false}>
          <Gantt
            init={init}
            tasks={PUSH === "exec" ? initialTasks : svarTasks}
            links={PUSH === "exec" ? initialLinks : svarLinks}
            columns={columns}
            gridWidth={540}
            cellHeight={34}
            scaleHeight={30}
            zoom={zoomConfig}
            taskTemplate={TaskTemplate}
            highlightTime={highlightTime}
          />
        </Theme>
        <TodayLine host={barsHost} tick={tick + zoom} />
      </div>

      {pending && impact ? (
        <div className="sg-toast" data-testid="proposal" role="status">
          <span className="sg-dot" />
          <strong>Agent proposal</strong>
          <span className="sg-toast-impact">
            Finish <b>{impact.finish}</b> · {impact.moved} tasks moved · {impact.newCrit} newly critical
          </span>
          <button className="sg-btn" onClick={reject}>Reject <kbd>⌘⌫</kbd></button>
          <button className="sg-btn primary" onClick={accept}>Accept <kbd>⌘↵</kbd></button>
        </div>
      ) : null}

      {DEBUG ? (
        <footer className="sg-debug" data-testid="stats">
          push={PUSH} · {Object.entries(stats).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(" · ")}
        </footer>
      ) : null}

      <Palette open={paletteOpen} onOpenChange={setPaletteOpen} actions={actions} container={rootRef.current} />
    </div>
  );
}
