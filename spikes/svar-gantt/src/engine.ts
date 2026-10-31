// Spike-grade scheduler: calendar days, FS links only, SNET pins.
// Stands in for the real engine so we can test how SVAR renders its output.

export type TaskType = "task" | "summary" | "milestone";

export interface MTask {
  id: string;
  text: string;
  type: TaskType;
  parent?: string;
  dur: number; // days
  preds: string[]; // finish-to-start
  snet?: number; // start-no-earlier-than, day index
  progress?: number; // % complete
}

export interface Sched {
  es: number;
  ef: number;
  slack: number;
  critical: boolean;
}

export function schedule(tasks: MTask[]): Map<string, Sched> {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const leaves = tasks.filter((t) => t.type !== "summary");
  const succs = new Map<string, string[]>(leaves.map((t) => [t.id, []]));
  const indeg = new Map<string, number>();
  for (const t of leaves) {
    const preds = t.preds.filter((p) => succs.has(p));
    indeg.set(t.id, preds.length);
    for (const p of preds) succs.get(p)!.push(t.id);
  }

  const order: string[] = [];
  const queue = leaves.filter((t) => indeg.get(t.id) === 0).map((t) => t.id);
  while (queue.length) {
    const id = queue.pop()!;
    order.push(id);
    for (const s of succs.get(id)!) {
      const d = indeg.get(s)! - 1;
      indeg.set(s, d);
      if (d === 0) queue.push(s);
    }
  }
  if (order.length !== leaves.length) throw new Error("dependency cycle");

  const out = new Map<string, Sched>();
  let projectEnd = 0;
  for (const id of order) {
    const t = byId.get(id)!;
    let es = t.snet ?? 0;
    for (const p of t.preds) {
      const ps = out.get(p);
      if (ps && ps.ef > es) es = ps.ef;
    }
    const ef = es + t.dur;
    out.set(id, { es, ef, slack: 0, critical: false });
    if (ef > projectEnd) projectEnd = ef;
  }

  const ls = new Map<string, number>();
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i];
    const t = byId.get(id)!;
    let lf = projectEnd;
    for (const s of succs.get(id)!) lf = Math.min(lf, ls.get(s)!);
    ls.set(id, lf - t.dur);
    const s = out.get(id)!;
    s.slack = lf - t.dur - s.es;
    s.critical = s.slack === 0;
  }

  // Summaries roll up from children (deepest first: children follow parents in list order).
  for (let i = tasks.length - 1; i >= 0; i--) {
    const t = tasks[i];
    if (t.type === "summary" && !out.has(t.id)) out.set(t.id, { es: 0, ef: 0, slack: 0, critical: false });
    if (!t.parent) continue;
    const cs = out.get(t.id)!;
    const ps = out.get(t.parent);
    if (!ps) out.set(t.parent, { es: cs.es, ef: cs.ef, slack: 0, critical: false });
    else {
      ps.es = Math.min(ps.es, cs.es);
      ps.ef = Math.max(ps.ef, cs.ef);
    }
  }
  return out;
}

const PHASES = ["Discovery", "Design", "Backend", "Frontend", "QA", "Launch prep", "Rollout", "Docs"];
const STEPS = ["Kickoff", "Research", "Spec", "Prototype", "Build", "Review", "Fix", "Test", "Sign-off"];

// Groups of 10: one summary + 9 children; last child is a milestone.
// Every third group hangs off the group two back, creating a parallel branch with slack.
export function generate(n: number): MTask[] {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const tasks: MTask[] = [];
  const groups = Math.max(1, Math.round(n / 10));
  const lastOf: string[] = [];
  for (let g = 0; g < groups; g++) {
    const gid = `g${g}`;
    const label = `${PHASES[g % PHASES.length]}${g >= PHASES.length ? ` ${Math.floor(g / PHASES.length) + 1}` : ""}`;
    tasks.push({ id: gid, text: label, type: "summary", dur: 0, preds: [] });
    let prev: string | undefined = g === 0 ? undefined : g % 3 === 2 && g >= 2 ? lastOf[g - 2] : lastOf[g - 1];
    for (let i = 0; i < 9; i++) {
      const id = `t${g}_${i}`;
      const milestone = i === 8;
      tasks.push({
        id,
        text: milestone ? `${label} done` : `${STEPS[i]}`,
        type: milestone ? "milestone" : "task",
        parent: gid,
        dur: milestone ? 0 : 1 + Math.floor(rnd() * 4),
        preds: prev ? [prev] : [],
      });
      prev = id;
    }
    lastOf.push(prev!);
  }
  return tasks;
}
