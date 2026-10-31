import type { Project, Task } from "./model";
import type { Schedule } from "./schedule";
import type { Minute } from "./time";

export interface Version {
  project: Project;
  schedule: Schedule;
}

export interface TaskChange {
  id: string;
  name: string;
  change: "added" | "removed" | "changed" | "moved";
  /** Input fields that differ (for "changed"). */
  fields: string[];
  before?: { start: Minute; finish: Minute; critical: boolean };
  after?: { start: Minute; finish: Minute; critical: boolean };
  /** Working minutes the start/finish moved (project calendar; positive = later). */
  startDelta: number;
  finishDelta: number;
}

export interface ProjectDiff {
  /** Working minutes the project finish moved (positive = later). */
  finishDelta: number;
  finishBefore: Minute;
  finishAfter: Minute;
  changes: TaskChange[];
  added: number;
  removed: number;
  edited: number;
  /** Knock-on moves: tasks whose dates changed although they weren't edited. */
  moved: number;
  newlyCritical: string[];
  noLongerCritical: string[];
}

const FIELDS: (keyof Task)[] = ["name", "parent", "duration", "after", "constraint", "deadline", "manual", "progress", "assign", "calendar", "notes"];

/** What changed between two versions of a plan, inputs and computed schedule both. */
export function diffVersions(a: Version, b: Version): ProjectDiff {
  const cal = b.project.calendars.get(b.project.calendar)!;
  const before = new Map(a.project.tasks.map((t) => [t.id, t]));
  const after = new Map(b.project.tasks.map((t) => [t.id, t]));
  const changes: TaskChange[] = [];
  const newlyCritical: string[] = [];
  const noLongerCritical: string[] = [];

  for (const t of b.project.tasks) {
    const sb = b.schedule.tasks.get(t.id)!;
    const now = { start: sb.start, finish: sb.finish, critical: sb.critical };
    const old = before.get(t.id);
    if (!old) {
      changes.push({ id: t.id, name: t.name, change: "added", fields: [], after: now, startDelta: 0, finishDelta: 0 });
      continue;
    }
    const sa = a.schedule.tasks.get(t.id)!;
    const was = { start: sa.start, finish: sa.finish, critical: sa.critical };
    const fields = FIELDS.filter((f) => JSON.stringify(old[f]) !== JSON.stringify(t[f]));
    const startDelta = cal.workBetween(was.start, now.start);
    const finishDelta = cal.workBetween(was.finish, now.finish);
    const moved = was.start !== now.start || was.finish !== now.finish;
    if (t.kind !== "summary") {
      if (now.critical && !was.critical) newlyCritical.push(t.id);
      if (!now.critical && was.critical) noLongerCritical.push(t.id);
    }
    if (fields.length || moved)
      changes.push({ id: t.id, name: t.name, change: fields.length ? "changed" : "moved", fields, before: was, after: now, startDelta, finishDelta });
  }
  for (const t of a.project.tasks) {
    if (after.has(t.id)) continue;
    const sa = a.schedule.tasks.get(t.id)!;
    changes.push({ id: t.id, name: t.name, change: "removed", fields: [], before: { start: sa.start, finish: sa.finish, critical: sa.critical }, startDelta: 0, finishDelta: 0 });
  }

  return {
    finishDelta: cal.workBetween(a.schedule.finish, b.schedule.finish),
    finishBefore: a.schedule.finish,
    finishAfter: b.schedule.finish,
    changes,
    added: changes.filter((c) => c.change === "added").length,
    removed: changes.filter((c) => c.change === "removed").length,
    edited: changes.filter((c) => c.change === "changed").length,
    moved: changes.filter((c) => c.change === "moved").length,
    newlyCritical,
    noLongerCritical,
  };
}

/** One line, e.g. "Finish +3d · 13 tasks moved · 2 newly critical · 1 added". */
export function summarizeDiff(d: ProjectDiff, minutesPerDay: number): string {
  if (!d.changes.length) return "No changes";
  const parts: string[] = [];
  const days = +(d.finishDelta / minutesPerDay).toFixed(1);
  parts.push(days === 0 ? "Finish unchanged" : `Finish ${days > 0 ? "+" : ""}${days}d`);
  if (d.moved) parts.push(`${d.moved} task${d.moved === 1 ? "" : "s"} moved`);
  if (d.newlyCritical.length) parts.push(`${d.newlyCritical.length} newly critical`);
  if (d.added) parts.push(`${d.added} added`);
  if (d.removed) parts.push(`${d.removed} removed`);
  if (d.edited) parts.push(`${d.edited} edited`);
  return parts.join(" · ");
}
