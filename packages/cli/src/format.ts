import {
  formatDate,
  formatDateTime,
  formatDep,
  formatDuration,
  type Committed,
  type Diagnostic,
  type ProjectDiff,
  type Task,
  type TaskSchedule,
} from "@simplegantt/core";
import { relative } from "node:path";

export const minutesPerDay = (c: Committed) => c.project.hoursPerDay * 60;

/** Working minutes as days, e.g. 3d, 0.5d, -1d. */
export function days(c: Committed, minutes: number): string {
  if (minutes === 0) return "0d";
  const d = formatDuration({ minutes: Math.abs(minutes), elapsed: false }, c.project);
  return minutes < 0 ? `-${d}` : d;
}

export const daysNum = (c: Committed, minutes: number) => +(minutes / minutesPerDay(c)).toFixed(2);

export function diagnosticLine(d: Diagnostic, file: string): string {
  const where = d.line ? `${relative(process.cwd(), file)}:${d.line}:${d.col}` : relative(process.cwd(), file);
  const path = d.line ? "" : d.path.length ? ` (at ${pathText(d.path)})` : "";
  return `${where}: ${d.severity}: ${d.message}${path}`;
}

const pathText = (p: (string | number)[]) => p.map((s, i) => (typeof s === "number" ? `[${s}]` : i ? `.${s}` : s)).join("");

export function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]!))).join("  ").trimEnd();
  return [line(headers), ...rows.map(line)].join("\n");
}

export function flags(t: Task, s: TaskSchedule): string[] {
  const f: string[] = [];
  if (t.kind === "milestone") f.push("milestone");
  if (t.kind === "summary") f.push("summary");
  if (t.manual) f.push("manual");
  if (s.critical && t.kind !== "summary") f.push("critical");
  if (s.totalSlack < 0 || (t.deadline !== undefined && s.finish > t.deadline)) f.push("late");
  return f;
}

export function depth(c: Committed, t: Task): number {
  let d = 0;
  for (let p = t.parent; p; p = c.project.tasks.find((x) => x.id === p)?.parent) d++;
  return d;
}

/** Stable JSON shape for one task (agents rely on this). */
export function taskJson(c: Committed, t: Task) {
  const s = c.schedule.tasks.get(t.id)!;
  return {
    id: t.id,
    name: t.name,
    kind: t.kind,
    parent: t.parent ?? null,
    start: formatDateTime(s.start),
    finish: formatDateTime(s.finish),
    lateStart: formatDateTime(s.lateStart),
    lateFinish: formatDateTime(s.lateFinish),
    durationDays: daysNum(c, s.duration),
    totalSlackDays: daysNum(c, s.totalSlack),
    freeSlackDays: daysNum(c, s.freeSlack),
    critical: s.critical,
    progress: s.progress,
    after: t.after.map((d) => formatDep(d, c.project)),
    /** What fixed the dates: "links" (see drivers), "constraint", "project-start", "manual" or "rollup". */
    datesSetBy: s.reason,
    drivers: s.drivers,
    constraint: t.constraint.type === "ASAP" ? null : `${t.constraint.type}${t.constraint.date !== undefined ? ` ${formatDateTime(t.constraint.date)}` : ""}`,
    deadline: t.deadline !== undefined ? formatDateTime(t.deadline) : null,
    assign: t.assign.map((a) => ({ resource: a.resource, units: a.units })),
    flags: flags(t, s),
  };
}

export function diffJson(c: Committed, d: ProjectDiff, summary: string) {
  return {
    summary,
    finishBefore: formatDateTime(d.finishBefore),
    finishAfter: formatDateTime(d.finishAfter),
    finishDeltaDays: daysNum(c, d.finishDelta),
    newlyCritical: d.newlyCritical,
    noLongerCritical: d.noLongerCritical,
    changes: d.changes.map((ch) => ({
      id: ch.id,
      name: ch.name,
      change: ch.change,
      fields: ch.fields,
      start: ch.after ? formatDateTime(ch.after.start) : null,
      finish: ch.after ? formatDateTime(ch.after.finish) : null,
      startDeltaDays: daysNum(c, ch.startDelta),
      finishDeltaDays: daysNum(c, ch.finishDelta),
    })),
  };
}

export function diffLines(c: Committed, d: ProjectDiff): string[] {
  const rows = d.changes.map((ch) => {
    const mark = { added: "+", removed: "-", changed: "~", moved: ">" }[ch.change];
    let detail: string;
    if (ch.change === "added") detail = `${formatDate(ch.after!.start)} → ${formatDate(ch.after!.finish)}`;
    else if (ch.change === "removed") detail = "removed";
    else {
      const moves = [
        ch.startDelta ? `start ${sign(days(c, ch.startDelta))}` : "",
        ch.finishDelta ? `finish ${sign(days(c, ch.finishDelta))}` : "",
      ].filter(Boolean);
      detail = [ch.fields.length ? `set ${ch.fields.join(", ")}` : "", ...moves].filter(Boolean).join(" · ") || "dates shifted within the day";
    }
    return [`${mark} ${ch.id}`, ch.name, detail];
  });
  return rows.length ? table(["", "", ""], rows).split("\n").slice(1) : [];
}

const sign = (s: string) => (s.startsWith("-") ? s : `+${s}`);
