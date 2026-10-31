import { expect } from "bun:test";
import { loadProject, schedule, type Schedule } from "../src";
import { formatDateTime } from "../src/time";

/** Load + schedule a project from a tasks block, failing the test on any error. */
export function plan(tasks: string, header = "project: { name: Test, start: 2026-11-02 }"): Schedule & { at: (id: string) => string } {
  const loaded = loadProject(`${header}\n${tasks}`);
  const errors = loaded.diagnostics.filter((d) => d.severity === "error");
  expect(errors).toEqual([]);
  const s = schedule(loaded.project!);
  expect(s.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return {
    ...s,
    /** "start → finish" for a task, e.g. "2026-11-02T08:00 → 2026-11-03T17:00". */
    at: (id: string) => {
      const t = s.tasks.get(id)!;
      return `${formatDateTime(t.start)} → ${formatDateTime(t.finish)}`;
    },
  };
}

export const H = 60;
export const D = 8 * H;
