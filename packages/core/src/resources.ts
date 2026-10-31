import type { Diagnostic } from "./load";
import type { Project } from "./model";
import type { Schedule } from "./schedule";
import { formatDate, MIN_PER_DAY } from "./time";

export interface DayLoad {
  /** Assigned working minutes that day (task working time × units). */
  work: number;
  /** Available minutes that day (working time × max units; 0 on days off). */
  capacity: number;
}

export interface Overload {
  fromDay: number;
  toDay: number;
  /** Highest load / capacity in the range; Infinity when work lands on a day off. */
  peak: number;
}

export interface ResourceLoad {
  resource: string;
  days: Map<number, DayLoad>;
  overloads: Overload[];
}

/** Per-day load for every resource, plus overallocation warnings. Never moves tasks (no leveling in v1). */
export function resourceLoad(project: Project, sched: Schedule): { loads: ResourceLoad[]; diagnostics: Diagnostic[] } {
  const cal = project.calendars.get(project.calendar)!;
  const loads = new Map<string, ResourceLoad>();
  for (const r of project.resources.values()) loads.set(r.id, { resource: r.id, days: new Map(), overloads: [] });

  for (const t of project.tasks) {
    if (t.kind !== "task" || !t.assign.length) continue;
    const s = sched.tasks.get(t.id);
    if (!s) continue;
    const taskCal = (t.calendar && project.calendars.get(t.calendar)) || cal;
    for (let day = Math.floor(s.start / MIN_PER_DAY); day * MIN_PER_DAY < s.finish; day++) {
      const dayStart = day * MIN_PER_DAY;
      let minutes = 0;
      for (const [a, b] of taskCal.hours(day)) minutes += Math.max(0, Math.min(dayStart + b, s.finish) - Math.max(dayStart + a, s.start));
      if (!minutes) continue;
      for (const { resource, units } of t.assign) {
        const r = project.resources.get(resource)!;
        const days = loads.get(resource)!.days;
        const d = days.get(day) ?? { work: 0, capacity: r.off.has(day) ? 0 : dayMinutes(cal.hours(day)) * r.maxUnits };
        d.work += minutes * units;
        days.set(day, d);
      }
    }
  }

  const diagnostics: Diagnostic[] = [];
  for (const load of loads.values()) {
    const days = [...load.days.entries()].filter(([, d]) => d.work > d.capacity + 1e-9).sort((a, b) => a[0] - b[0]);
    let cur: Overload | undefined;
    for (const [day, d] of days) {
      const ratio = d.capacity > 0 ? d.work / d.capacity : Infinity;
      if (cur && day <= nextWorkingDay(cur.toDay, cal.hours.bind(cal))) {
        cur.toDay = day;
        cur.peak = Math.max(cur.peak, ratio);
      } else load.overloads.push((cur = { fromDay: day, toDay: day, peak: ratio }));
    }
    for (const o of load.overloads) {
      const range = o.fromDay === o.toDay ? formatDate(o.fromDay * MIN_PER_DAY) : `${formatDate(o.fromDay * MIN_PER_DAY)}..${formatDate(o.toDay * MIN_PER_DAY)}`;
      const what = o.peak === Infinity ? "has work assigned on a day off" : `is overallocated (peak ${Math.round(o.peak * 100)}%)`;
      diagnostics.push({ severity: "warning", path: ["resources", load.resource], message: `${load.resource} ${what}: ${range}` });
    }
  }
  return { loads: [...loads.values()], diagnostics };
}

const dayMinutes = (h: readonly (readonly [number, number])[]) => h.reduce((s, [a, b]) => s + b - a, 0);

/** Consecutive overloads separated only by non-working days count as one range. */
function nextWorkingDay(day: number, hours: (d: number) => readonly (readonly [number, number])[]): number {
  let d = day + 1;
  for (let i = 0; i < 14 && dayMinutes(hours(d)) === 0; i++) d++;
  return d;
}
