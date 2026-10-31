import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MAIN = join(import.meta.dir, "../src/main.ts");
let dir: string;

function sg(...args: string[]) {
  const p = Bun.spawnSync(["bun", MAIN, ...args], { cwd: dir, env: { ...process.env, SGANTT_FILE: "" } });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}
const sgJson = (...args: string[]) => JSON.parse(sg(...args, "--json").out);
const file = () => join(dir, "plan.gantt.yaml");
const read = () => readFileSync(file(), "utf8");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sgantt-"));
  expect(sg("init", "Plan", "--start", "2026-11-02").code).toBe(0);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("sgantt", () => {
  test("add and list (json)", () => {
    sg("add", "Design", "-d", "3d");
    sg("add", "Build", "-d", "2d", "--after", "design");
    const tasks = sgJson("list");
    expect(tasks.map((t: { id: string; start: string; finish: string }) => [t.id, t.start, t.finish])).toEqual([
      ["design", "2026-11-02T08:00", "2026-11-04T17:00"],
      ["build", "2026-11-05T08:00", "2026-11-06T17:00"],
    ]);
    expect(tasks[1]).toMatchObject({ after: ["design"], critical: true, totalSlackDays: 0, durationDays: 2 });
  });

  test("edit output reports schedule impact", () => {
    sg("add", "Design", "-d", "3d");
    sg("add", "Build", "-d", "2d", "--after", "design");
    const r = sgJson("set", "design", "duration=5d");
    expect(r.ok).toBe(true);
    expect(r.impact.summary).toBe("Finish +2d · 1 task moved · 1 edited");
    expect(r.impact.changes.find((c: { id: string }) => c.id === "build")).toMatchObject({ change: "moved", startDeltaDays: 2 });
  });

  test("invalid edits are refused and leave the file untouched", () => {
    sg("add", "A", "-d", "1d");
    sg("add", "B", "-d", "1d", "--after", "a");
    const before = read();
    const r = sg("link", "b", "a");
    expect(r.code).toBe(1);
    expect(r.err).toContain("dependency cycle");
    expect(read()).toBe(before);
    const j = JSON.parse(sg("set", "a", "duration=soon", "--json").out);
    expect(j.ok).toBe(false);
    expect(j.error).toContain('invalid duration "soon"');
    expect(sg("set", "zz", "duration=1d").err).toContain('unknown task "zz"');
  });

  test("check points at file:line:col for hand edits", () => {
    writeFileSync(file(), `${read()}  - { id: a, name: A, duration: 1d, after: b }\n`);
    const r = sg("check");
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/plan\.gantt\.yaml:\d+:\d+: error: unknown task "b"/);
    expect(sgJson("check").ok).toBe(false);
  });

  test("rename updates references", () => {
    sg("add", "A", "-d", "1d");
    sg("add", "B", "-d", "1d", "--after", "a+1d");
    sg("set", "a", "id=alpha", "name=Alpha");
    expect(sgJson("show", "b").after).toEqual(["alpha+1d"]);
  });

  test("diff, accept and reject", () => {
    sg("add", "A", "-d", "1d");
    expect(sgJson("diff").summary).toBe("Finish +1d · 1 added");
    expect(sg("accept").code).toBe(0);
    expect(sgJson("diff").summary).toBe("No changes");
    sg("set", "a", "duration=3d");
    expect(sgJson("diff").summary).toBe("Finish +2d · 1 edited");
    expect(sg("reject").code).toBe(0);
    expect(sgJson("show", "a").durationDays).toBe(1);
  });

  test("comments survive CLI edits", () => {
    writeFileSync(file(), read().replace("tasks:\n", "tasks:\n  # keep me\n  - { id: a, name: A, duration: 1d } # inline note\n"));
    sg("add", "B", "-d", "1d", "--after", "a");
    sg("set", "a", "progress=50");
    const text = read();
    expect(text).toContain("# keep me");
    expect(text).toContain("{ id: a, name: A, duration: 1d, progress: 50 } # inline note");
    expect(text).toContain("{ id: b, name: B, duration: 1d, after: a }");
  });

  test("project file discovery", () => {
    writeFileSync(join(dir, "other.gantt.yaml"), read());
    expect(sg("list").err).toContain("several project files here");
    expect(sg("list", "--file", "plan.gantt.yaml").code).toBe(0);
    rmSync(join(dir, "other.gantt.yaml"));
    rmSync(file());
    expect(sg("list").err).toContain("run `sgantt init`");
  });

  test("init refuses to overwrite and writes an accepted snapshot", () => {
    expect(sg("init", "Plan").err).toContain("already exists");
    expect(existsSync(join(dir, ".gantt", "plan.accepted.yaml"))).toBe(true);
  });

  test("agent guide", () => {
    expect(sg("agent-guide").out).toContain("# SimpleGantt — guide for agents");
  });

  test("export writes each format; import reads it back", () => {
    sg("add", "Design", "-d", "3d");
    sg("add", "Build", "-d", "2d", "--after", "design.SS+1d");
    const r = sgJson("export", "--format", "mspdi");
    expect(r).toMatchObject({ ok: true, format: "mspdi" });
    expect(readFileSync(r.file, "utf8")).toContain("<Project xmlns");
    expect(sgJson("export", "-o", "out.xlsx").format).toBe("xlsx"); // format from the extension
    expect(sg("export", "--format", "jira-csv", "-o", "-").out).toContain("Work item ID");

    const imp = sgJson("import", "plan.xml", "-o", "copy.gantt.yaml");
    expect(imp).toMatchObject({ ok: true, format: "mspdi" });
    const copy = readFileSync(join(dir, "copy.gantt.yaml"), "utf8");
    expect(copy).toContain("after: design.SS+1d");
    expect(sg("import", "plan.xml", "-o", "copy.gantt.yaml").err).toContain("already exists");
  });

  test("import --replace makes a pending proposal", () => {
    sg("add", "Design", "-d", "3d");
    sg("accept");
    writeFileSync(join(dir, "jira.csv"), "Summary,Issue id,Issue Type,Start date,Due date\nDesign,1,Task,2026-11-02,2026-11-06\nShip,2,Task,2026-11-09,2026-11-09\n");
    expect(sg("import", "jira.csv", "--replace").code).toBe(0);
    expect(read()).toContain("id: design"); // kept the existing id
    expect(sg("diff").out).toContain("1 added");
  });

  test("import explains unreadable files", () => {
    writeFileSync(join(dir, "plan.mpp"), "binary");
    const r = sg("import", "plan.mpp");
    expect(r.code).toBe(1);
    expect(r.err).toContain("Save As › XML");
  });
});
