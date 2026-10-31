import { formatDep, type Committed, type Dep, type DepType } from "@simplegantt/core";

/** How each link type reads to a person. */
export const RELATION: Record<DepType, { short: string; verb: (pred: string, succ: string) => string }> = {
  FS: { short: "Finish → Start", verb: (p, s) => `${s} starts after ${p} finishes` },
  SS: { short: "Start → Start", verb: (p, s) => `${s} starts after ${p} starts` },
  FF: { short: "Finish → Finish", verb: (p, s) => `${s} finishes after ${p} finishes` },
  SF: { short: "Start → Finish", verb: (p, s) => `${s} finishes after ${p} starts` },
};
export const LINK_TYPES: DepType[] = ["FS", "SS", "FF", "SF"];

/** "+2d", "-1d", "+50%", "+1ed" or "" for no lag. */
export function lagText(dep: Dep, c: Committed): string {
  const ref = formatDep(dep, c.project);
  return ref.slice(dep.from.length).replace(/^\.(FS|SS|FF|SF)/, "");
}

export function lagPhrase(dep: Dep, c: Committed): string {
  const lag = lagText(dep, c);
  if (!lag) return "";
  const n = lag.slice(1);
  const unit = n.endsWith("%") ? " of its duration" : n.includes("e") ? " (calendar time)" : "";
  return lag.startsWith("-") ? `, overlapping by ${n.replace("e", "")}${unit}` : `, ${n.replace("e", "")} later${unit}`;
}

export interface TaskPath {
  /** Everything this task waits on, directly or indirectly. */
  preds: Set<string>;
  /** Everything waiting on this task. */
  succs: Set<string>;
  /** The chain of driving predecessors: what actually sets this task's dates. */
  driving: Set<string>;
  /** Link ids (`from>to`) along each chain. */
  predLinks: Set<string>;
  succLinks: Set<string>;
  drivingLinks: Set<string>;
}

/**
 * MS Project's "task path": select a task to see what it waits on, what waits on it, and which predecessors
 * actually drive its dates. Links on a summary count for everything under it.
 */
export function taskPath(c: Committed, id: string): TaskPath {
  const tasks = c.project.tasks;
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const ancestors = (tid: string) => {
    const out: string[] = [];
    for (let p = byId.get(tid)?.parent; p; p = byId.get(p)?.parent) out.push(p);
    return out;
  };
  const succOf = new Map<string, string[]>();
  for (const t of tasks) for (const d of t.after) (succOf.get(d.from) ?? succOf.set(d.from, []).get(d.from)!).push(t.id);
  const kids = new Map<string, string[]>();
  for (const t of tasks) if (t.parent) (kids.get(t.parent) ?? kids.set(t.parent, []).get(t.parent)!).push(t.id);
  const descendants = (tid: string): string[] => (kids.get(tid) ?? []).flatMap((k) => [k, ...descendants(k)]);

  const preds = new Set<string>();
  const predLinks = new Set<string>();
  const back = [id];
  while (back.length) {
    const cur = back.pop()!;
    for (const holder of [cur, ...ancestors(cur)])
      for (const d of byId.get(holder)?.after ?? []) {
        predLinks.add(`${d.from}>${holder}`);
        if (!preds.has(d.from) && d.from !== id) {
          preds.add(d.from);
          back.push(d.from);
        }
      }
  }

  const succs = new Set<string>();
  const succLinks = new Set<string>();
  const fwd = [id];
  while (fwd.length) {
    const cur = fwd.pop()!;
    // Waiting on a summary means waiting on everything inside it.
    for (const holder of [cur, ...ancestors(cur)])
      for (const s of succOf.get(holder) ?? []) {
        succLinks.add(`${holder}>${s}`);
        for (const x of [s, ...descendants(s)])
          if (!succs.has(x) && x !== id) {
            succs.add(x);
            fwd.push(x);
          }
      }
  }

  const driving = new Set<string>();
  const drivingLinks = new Set<string>();
  const walk = [id];
  while (walk.length) {
    const cur = walk.pop()!;
    for (const d of c.schedule.tasks.get(cur)?.drivers ?? []) {
      const holder = [cur, ...ancestors(cur)].find((h) => byId.get(h)?.after.some((x) => x.from === d)) ?? cur;
      drivingLinks.add(`${d}>${holder}`);
      if (!driving.has(d)) {
        driving.add(d);
        walk.push(d);
      }
    }
  }
  return { preds, succs, driving, predLinks, succLinks, drivingLinks };
}

/** SVAR writes string ids into data attributes with a ":" prefix (lib-dom's setID). */
export const domId = (id: string) => `:${id}`;
export const fromDomId = (s: string) => s.replace(/^:/, "");
const sel = (attr: string, v: string) => `[${attr}="${CSS.escape(domId(v))}"]`;

/** Styles that paint a task path onto SVAR's bars and links (which re-render, so classes would be lost). */
export function taskPathCss(p: TaskPath, id: string): string {
  const LIMIT = 3000;
  const bars = (ids: Iterable<string>) => [...ids].slice(0, LIMIT).map((x) => `.sg.has-path .wx-bar${sel("data-id", x)}`);
  const links = (ids: Iterable<string>) => [...ids].slice(0, LIMIT).map((x) => `.sg.has-path .wx-line${sel("data-link-id", x)} > .wx-line-draw`);
  const rules: string[] = [];
  const on = [...bars([id]), ...bars(p.preds), ...bars(p.succs)];
  rules.push(`.sg.has-path .wx-bar { opacity: .32; transition: opacity .12s ease-out; }`);
  rules.push(`.sg.has-path .wx-line > .wx-line-draw { opacity: .25; }`);
  if (on.length) rules.push(`${on.join(",")} { opacity: 1; }`);
  const pred = bars([...p.preds].filter((x) => !p.driving.has(x)));
  if (pred.length) rules.push(`${pred.map((s) => `${s} .sg-fill`).join(",")} { box-shadow: 0 0 0 1.5px var(--path-pred); }`);
  const drv = bars(p.driving);
  if (drv.length) rules.push(`${drv.map((s) => `${s} .sg-fill`).join(",")} { box-shadow: 0 0 0 2px var(--path-driving); }`);
  const succ = bars(p.succs);
  if (succ.length) rules.push(`${succ.map((s) => `${s} .sg-fill`).join(",")} { box-shadow: 0 0 0 1.5px var(--path-succ); }`);
  const pl = links([...p.predLinks].filter((l) => !p.drivingLinks.has(l)));
  if (pl.length) rules.push(`${pl.join(",")} { opacity: 1; stroke: var(--path-pred); }`);
  const sl = links(p.succLinks);
  if (sl.length) rules.push(`${sl.join(",")} { opacity: 1; stroke: var(--path-succ); }`);
  const dl = links(p.drivingLinks);
  if (dl.length) rules.push(`${dl.join(",")} { opacity: 1; stroke: var(--path-driving); stroke-width: 2.25; }`);
  return rules.join("\n");
}
