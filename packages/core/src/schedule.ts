import type { Calendar } from "./calendar";
import type { Diagnostic } from "./load";
import type { DepType, Lag, Project, Task } from "./model";
import { formatDateTime, type Minute } from "./time";

export interface TaskSchedule {
  id: string;
  start: Minute;
  finish: Minute;
  lateStart: Minute;
  lateFinish: Minute;
  /** Working minutes the task can slip without moving the project finish (negative = already late). */
  totalSlack: number;
  /** Working minutes the task can slip without moving any successor. */
  freeSlack: number;
  critical: boolean;
  /** Working minutes between start and finish (calendar minutes for elapsed tasks). */
  duration: number;
  /** % complete; duration-weighted for summaries. */
  progress: number;
  /** What fixed the start date: links (see `drivers`), a constraint, the project start, manual dates, or subtasks. */
  reason: "links" | "constraint" | "project-start" | "manual" | "rollup";
  /** Predecessors (as written in `after`) whose links determine the dates: MS Project's driving predecessors. */
  drivers: string[];
}

export interface Schedule {
  start: Minute;
  finish: Minute;
  tasks: Map<string, TaskSchedule>;
  /** Critical leaf tasks in start order. */
  criticalPath: string[];
  diagnostics: Diagnostic[];
}

interface Edge {
  from: string; // leaf
  to: string; // leaf
  type: DepType;
  lag: Lag;
  via: string; // the predecessor as written in `after` (may be a summary)
}

interface Dates {
  s: Minute;
  f: Minute;
}

/**
 * Critical-path scheduling with working-time calendars, MS Project semantics:
 * forward pass for early dates, backward pass for late dates and slack, then summaries roll up.
 * Links to or from summary tasks apply to every leaf beneath them (finish-to-start only).
 */
export function schedule(project: Project): Schedule {
  const diagnostics: Diagnostic[] = [];
  const index = new Map(project.tasks.map((t, i) => [t.id, i]));
  const byId = new Map(project.tasks.map((t) => [t.id, t]));
  const warn = (id: string, path: (string | number)[], message: string, severity: Diagnostic["severity"] = "warning") =>
    diagnostics.push({ severity, path: ["tasks", index.get(id)!, ...path], message });

  const projectCal = project.calendars.get(project.calendar)!;
  const calOf = (t: Task): Calendar => (t.calendar && project.calendars.get(t.calendar)) || projectCal;

  // Hierarchy
  const children = new Map<string, string[]>();
  for (const t of project.tasks) if (t.parent) (children.get(t.parent) ?? children.set(t.parent, []).get(t.parent)!).push(t.id);
  const leavesUnder = memo((id: string): string[] => {
    const kids = children.get(id);
    return kids ? kids.flatMap((k) => leavesUnder(k)) : [id];
  });

  // Leaf-level edges: expand summary endpoints, and inherit links declared on ancestor summaries.
  const leaves = project.tasks.filter((t) => t.kind !== "summary");
  const incoming = new Map<string, Edge[]>(leaves.map((t) => [t.id, []]));
  const outgoing = new Map<string, Edge[]>(leaves.map((t) => [t.id, []]));
  for (const t of project.tasks) {
    for (const dep of t.after) {
      const viaSummary = t.kind === "summary" || byId.get(dep.from)!.kind === "summary";
      if (viaSummary && dep.type !== "FS") {
        warn(t.id, ["after"], `links to or from summary tasks must be finish-to-start; "${dep.from}.${dep.type}" is not supported`, "error");
        continue;
      }
      for (const from of leavesUnder(dep.from))
        for (const to of leavesUnder(t.id)) {
          if (from === to) continue;
          const e: Edge = { from, to, type: dep.type, lag: dep.lag, via: dep.from };
          incoming.get(to)!.push(e);
          outgoing.get(from)!.push(e);
        }
    }
  }

  const order = topoSort(leaves, incoming, outgoing);
  if (!order.ok) {
    warn(order.cycle[0]!, ["after"], `dependency cycle: ${[...order.cycle, order.cycle[0]].join(" → ")}`, "error");
  }
  if (diagnostics.some((d) => d.severity === "error") || !order.ok)
    return { start: project.start, finish: project.start, tasks: new Map(), criticalPath: [], diagnostics };

  const early = new Map<string, Dates>();
  const why = new Map<string, { reason: TaskSchedule["reason"]; drivers: string[] }>();
  const late = new Map<string, Dates>();
  const work = (id: string) => byId.get(id)!.duration.minutes;

  // Moving a date by a lag, measured on the successor's calendar.
  const shift = (t: Minute, lag: Lag, pred: string, cal: Calendar, dir: 1 | -1): Minute => {
    if (lag.kind === "elapsed") return t + dir * lag.minutes;
    const m = lag.kind === "percent" ? Math.round((work(pred) * lag.value) / 100) : lag.minutes;
    return cal.add(t, dir * m);
  };
  const finishFrom = (t: Task, s: Minute) =>
    t.kind === "milestone" ? s : t.duration.elapsed ? s + t.duration.minutes : calOf(t).add(s, t.duration.minutes);
  const startFrom = (t: Task, f: Minute) =>
    t.kind === "milestone" ? f : t.duration.elapsed ? f - t.duration.minutes : calOf(t).sub(f, t.duration.minutes);
  const snapStart = (t: Task, s: Minute) => (t.kind === "milestone" || t.duration.elapsed ? s : calOf(t).nextWorking(s));
  const snapFinish = (t: Task, f: Minute) => (t.kind === "milestone" || t.duration.elapsed ? f : calOf(t).prevWorking(f));

  // ---- Forward pass ----
  for (const id of order.ids) {
    const t = byId.get(id)!;
    if (t.manual) {
      early.set(id, { s: t.manual.start, f: t.manual.finish });
      why.set(id, { reason: "manual", drivers: [] });
      continue;
    }
    const cal = calOf(t);
    let linkS = -Infinity;
    let fMin = -Infinity;
    const bounds: { e: Edge; b: Minute }[] = [];
    for (const e of incoming.get(id)!) {
      const p = early.get(e.from)!;
      const b = shift(e.type === "FS" || e.type === "FF" ? p.f : p.s, e.lag, e.from, cal, 1);
      bounds.push({ e, b });
      if (e.type === "FS" || e.type === "SS") linkS = Math.max(linkS, b);
      else fMin = Math.max(fMin, b);
    }
    const c = t.constraint;
    const linkFMin = fMin;
    let s = Math.max(project.start, linkS);
    if (c.type === "SNET") s = Math.max(s, c.date!);
    if (c.type === "FNET") fMin = Math.max(fMin, c.date!);
    s = snapStart(t, s);
    const byStart = s;
    if (fMin > finishFrom(t, s)) s = Math.max(s, snapStart(t, startFrom(t, fMin)));

    // Which inputs actually set the date (ties: every input that lands on it drives).
    let reason: TaskSchedule["reason"] = "project-start";
    let drivers: string[] = [];
    if (s > byStart) {
      drivers = bounds.filter((x) => (x.e.type === "FF" || x.e.type === "SF") && x.b === fMin).map((x) => x.e.via);
      reason = drivers.length && linkFMin >= fMin ? "links" : "constraint";
    } else {
      drivers = bounds.filter((x) => (x.e.type === "FS" || x.e.type === "SS") && snapStart(t, x.b) === s).map((x) => x.e.via);
      if (drivers.length) reason = "links";
      else if (c.type === "SNET" && snapStart(t, c.date!) === s && s > snapStart(t, project.start)) reason = "constraint";
    }

    if (c.type === "MSO" || c.type === "MFO") {
      const forced = c.type === "MSO" ? snapStart(t, c.date!) : startFrom(t, c.date!);
      if (s > forced) warn(id, ["constraint"], `predecessors push this task to ${formatDateTime(s)}, past its ${c.type} date`);
      s = forced;
      reason = "constraint";
      drivers = [];
    }
    early.set(id, { s, f: finishFrom(t, s) });
    why.set(id, { reason, drivers: [...new Set(drivers)] });
  }

  let projectFinish = project.start;
  for (const d of early.values()) projectFinish = Math.max(projectFinish, d.f);

  // Latest dates for `id` that keep every successor's `succ` dates (and `end`) intact.
  const latestDates = (id: string, succ: Map<string, Dates>, end: Minute): Dates => {
    const t = byId.get(id)!;
    let f = end;
    let sMax = Infinity;
    for (const e of outgoing.get(id)!) {
      const scal = calOf(byId.get(e.to)!);
      const d = succ.get(e.to)!;
      const bound = shift(e.type === "FS" || e.type === "SS" ? d.s : d.f, e.lag, id, scal, -1);
      if (e.type === "FS" || e.type === "FF") f = Math.min(f, bound);
      else sMax = Math.min(sMax, bound);
    }
    const c = t.constraint;
    if (c.type === "FNLT") f = Math.min(f, c.date!);
    if (c.type === "SNLT") sMax = Math.min(sMax, c.date!);
    if (t.deadline !== undefined) f = Math.min(f, t.deadline);
    if (sMax < Infinity) f = Math.min(f, finishFrom(t, sMax));
    f = snapFinish(t, f);
    return { s: startFrom(t, f), f };
  };

  // ---- Backward pass ----
  for (let i = order.ids.length - 1; i >= 0; i--) {
    const id = order.ids[i]!;
    const t = byId.get(id)!;
    const c = t.constraint;
    late.set(id, c.type === "MSO" || c.type === "MFO" ? early.get(id)! : latestDates(id, late, projectFinish));
  }

  // ---- ALAP: consume free slack, latest successors first, so no successor or the finish moves ----
  for (let i = order.ids.length - 1; i >= 0; i--) {
    const id = order.ids[i]!;
    const t = byId.get(id)!;
    if (t.constraint.type !== "ALAP" || t.manual) continue;
    const d = latestDates(id, early, projectFinish);
    if (d.s > early.get(id)!.s) {
      early.set(id, d);
      why.set(id, { reason: "constraint", drivers: [] });
    }
  }

  // ---- Results for leaves ----
  const out = new Map<string, TaskSchedule>();
  for (const t of leaves) {
    const cal = calOf(t);
    const e = early.get(t.id)!;
    const l = late.get(t.id)!;
    const totalSlack = Math.min(cal.workBetween(e.s, l.s), cal.workBetween(e.f, l.f));
    const free = latestDates(t.id, early, projectFinish);
    const freeSlack = Math.max(0, Math.min(totalSlack, cal.workBetween(e.f, free.f)));
    out.set(t.id, {
      id: t.id,
      start: e.s,
      finish: e.f,
      lateStart: l.s,
      lateFinish: l.f,
      totalSlack,
      freeSlack,
      critical: totalSlack <= 0,
      duration: t.duration.elapsed ? e.f - e.s : cal.workBetween(e.s, e.f),
      progress: t.progress,
      ...(why.get(t.id) ?? { reason: "project-start", drivers: [] }),
    });
    if (t.deadline !== undefined && e.f > t.deadline)
      warn(t.id, ["deadline"], `finishes ${formatDateTime(e.f)}, after its deadline ${formatDateTime(t.deadline)}`);
    const c = t.constraint;
    if (c.type === "SNLT" && e.s > c.date!) warn(t.id, ["constraint"], `starts ${formatDateTime(e.s)}, after its SNLT date`);
    if (c.type === "FNLT" && e.f > c.date!) warn(t.id, ["constraint"], `finishes ${formatDateTime(e.f)}, after its FNLT date`);
  }

  // ---- Summaries roll up from their children ----
  const rollup = (id: string): TaskSchedule => {
    const done = out.get(id);
    if (done) return done;
    const kids = (children.get(id) ?? []).map(rollup);
    const t = byId.get(id)!;
    const cal = calOf(t);
    let s = Infinity, f = -Infinity, ls = Infinity, lf = -Infinity, weight = 0, weighted = 0;
    for (const k of kids) {
      s = Math.min(s, k.start);
      f = Math.max(f, k.finish);
      ls = Math.min(ls, k.lateStart);
      lf = Math.max(lf, k.lateFinish);
      weight += k.duration;
      weighted += k.duration * k.progress;
    }
    if (!kids.length) s = f = ls = lf = project.start;
    const totalSlack = cal.workBetween(f, lf);
    const ts: TaskSchedule = {
      id,
      start: s,
      finish: f,
      lateStart: ls,
      lateFinish: lf,
      totalSlack,
      freeSlack: 0,
      critical: totalSlack <= 0,
      duration: cal.workBetween(s, f),
      progress: weight > 0 ? Math.round(weighted / weight) : kids.length ? Math.round(kids.reduce((a, k) => a + k.progress, 0) / kids.length) : t.progress,
      reason: "rollup",
      drivers: [],
    };
    out.set(id, ts);
    return ts;
  };
  for (const t of project.tasks) if (t.kind === "summary") rollup(t.id);

  // Keep file order in the map.
  const tasks = new Map(project.tasks.map((t) => [t.id, out.get(t.id)!]));
  const criticalPath = leaves
    .filter((t) => tasks.get(t.id)!.critical)
    .sort((a, b) => tasks.get(a.id)!.start - tasks.get(b.id)!.start)
    .map((t) => t.id);
  return { start: project.start, finish: projectFinish, tasks, criticalPath, diagnostics };
}

function topoSort(
  leaves: Task[],
  incoming: Map<string, Edge[]>,
  outgoing: Map<string, Edge[]>,
): { ok: true; ids: string[] } | { ok: false; cycle: string[] } {
  const indeg = new Map(leaves.map((t) => [t.id, incoming.get(t.id)!.length]));
  // Seed in file order so independent tasks keep a stable, readable order.
  const queue = leaves.filter((t) => indeg.get(t.id) === 0).map((t) => t.id);
  const ids: string[] = [];
  for (let q = 0; q < queue.length; q++) {
    const id = queue[q]!;
    ids.push(id);
    for (const e of outgoing.get(id)!) {
      const d = indeg.get(e.to)! - 1;
      indeg.set(e.to, d);
      if (d === 0) queue.push(e.to);
    }
  }
  if (ids.length === leaves.length) return { ok: true, ids };
  return { ok: false, cycle: findCycle(new Set(leaves.map((t) => t.id).filter((id) => indeg.get(id)! > 0)), outgoing) };
}

function findCycle(remaining: Set<string>, outgoing: Map<string, Edge[]>): string[] {
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (id: string): string[] | null => {
    state.set(id, 1);
    stack.push(id);
    for (const e of outgoing.get(id)!) {
      if (!remaining.has(e.to)) continue;
      if (state.get(e.to) === 1) return stack.slice(stack.indexOf(e.to));
      if (!state.has(e.to)) {
        const c = visit(e.to);
        if (c) return c;
      }
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };
  for (const id of remaining) if (!state.has(id)) {
    const c = visit(id);
    if (c) return c;
  }
  return [...remaining];
}

function memo<A, R>(fn: (a: A) => R): (a: A) => R {
  const cache = new Map<A, R>();
  return (a) => {
    if (!cache.has(a)) cache.set(a, fn(a));
    return cache.get(a)!;
  };
}
