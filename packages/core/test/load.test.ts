import { describe, expect, test } from "bun:test";
import { loadProject } from "../src";

const head = "project: { name: T, start: 2026-11-02 }\n";
const errorsOf = (text: string) => loadProject(text).diagnostics.filter((d) => d.severity === "error");

describe("loadProject", () => {
  test("loads a full example", () => {
    const r = loadProject(`project:
  name: Website relaunch
  start: 2026-11-02
calendars:
  standard:
    hours: ["09:00-13:00", "14:00-18:00"]
    holidays: [2026-12-25, 2026-12-28..2026-12-31]
resources:
  alice: { name: Alice Chen }
  bob: { name: Bob Ruiz, max: 100%, off: [2026-11-23..2026-11-27] }
tasks:
  - id: design
    name: Design
    duration: 5d
    assign: [alice]
  - { id: backend, name: Backend }
  - { id: api, name: Build API, parent: backend, duration: 10d, after: design, assign: [alice, bob@50%] }
  - { id: db, name: Database migration, parent: backend, duration: 3d, after: api.SS+2d, constraint: SNET 2026-11-16 }
  - { id: launch, name: Launch, milestone: true, after: [api, db+1ed], deadline: 2026-12-11 }
`);
    expect(r.diagnostics).toEqual([]);
    const p = r.project!;
    expect(p.tasks.map((t) => t.kind)).toEqual(["task", "summary", "task", "task", "milestone"]);
    expect(p.tasks[2]!.assign).toEqual([{ resource: "alice", units: 1 }, { resource: "bob", units: 0.5 }]);
    expect(p.resources.get("bob")!.off.size).toBe(5);
  });

  test("unknown dependency suggests the closest id, with a line number", () => {
    const [e] = errorsOf(`${head}tasks:
  - { id: api, name: API, duration: 1d }
  - id: web
    name: Web
    duration: 1d
    after: apii
`);
    expect(e!.message).toBe('unknown task "apii" — did you mean "api"?');
    expect(e!.path).toEqual(["tasks", 1, "after"]);
    expect(e!.line).toBe(7);
  });

  test("unknown fields are named", () => {
    const [e] = errorsOf(`${head}tasks:
  - { id: a, name: A, durration: 1d }
`);
    expect(e!.message).toBe("unknown field: durration");
    expect(e!.line).toBe(3);
  });

  test("structural mistakes", () => {
    const msgs = errorsOf(`${head}tasks:
  - { id: a, name: A, duration: 1d }
  - { id: a, name: Again, duration: 1d }
  - { id: s, name: Summary, duration: 3d }
  - { id: k, name: Kid, parent: s, duration: 1d }
  - { id: x, name: X, duration: 1d, start: 2026-11-05 }
  - { id: y, name: Y, duration: 1d, after: y }
  - { id: z, name: Z, duration: fast }
  - { id: w, name: W, duration: 1d, constraint: SOON 2026-11-05 }
  - { id: v, name: V, duration: 1d, assign: [carol] }
`).map((d) => d.message);
    expect(msgs).toContain('duplicate task id "a"');
    expect(msgs).toContain("summary tasks take their dates from their subtasks; remove duration");
    expect(msgs).toContain("start/finish are only for manual tasks; use `constraint: SNET <date>` or `after:` to position a task");
    expect(msgs).toContain("a task cannot depend on itself");
    expect(msgs).toContain('invalid duration "fast" (use e.g. 4h, 5d, 2w, 3ed)');
    expect(msgs.some((m) => m.startsWith('invalid constraint "SOON'))).toBe(true);
    expect(msgs).toContain('unknown resource "carol"');
  });

  test("parent loops are caught", () => {
    const msgs = errorsOf(`${head}tasks:
  - { id: a, name: A, parent: b }
  - { id: b, name: B, parent: a }
  - { id: c, name: C, parent: a, duration: 1d }
`).map((d) => d.message);
    expect(msgs.some((m) => m.includes("parent chain loops"))).toBe(true);
  });

  test("missing duration is a warning that assumes 1d", () => {
    const r = loadProject(`${head}tasks:
  - { id: a, name: A }
`);
    expect(r.diagnostics.map((d) => [d.severity, d.message])).toEqual([["warning", "no duration given; assuming 1d"]]);
    expect(r.project!.tasks[0]!.duration.minutes).toBe(480);
  });

  test("YAML syntax errors have positions", () => {
    const [e] = errorsOf(`${head}tasks:\n  - { id: a, name: A\n`);
    expect(e!.line).toBeGreaterThan(0);
  });

  test("invalid dates", () => {
    const msgs = errorsOf(`project: { name: T, start: 2026-02-30 }\n`).map((d) => d.message);
    expect(msgs[0]).toContain('invalid date "2026-02-30"');
  });
});
