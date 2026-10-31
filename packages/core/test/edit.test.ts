import { describe, expect, test } from "bun:test";
import { diffVersions, EditError, ProjectEditor, summarizeDiff, validateText } from "../src";

const base = `# Relaunch plan — owned by the web team
project: { name: Relaunch, start: 2026-11-02 }

tasks:
  - { id: design, name: Design, duration: 3d } # rough estimate
  - { id: build, name: Build }
  - { id: api, name: Build API, parent: build, duration: 5d, after: design }
  - { id: web, name: Web app, parent: build, duration: 4d, after: [design, api.SS+2d] }
  # launch gate
  - { id: launch, name: Launch, milestone: true, after: build }
`;

const ids = (e: ProjectEditor) => e.ids().join(" ");

describe("ProjectEditor", () => {
  test("adds tasks in the file's style and keeps comments", () => {
    const e = new ProjectEditor(base);
    const id = e.add({ name: "Write docs", duration: "2d", after: ["api"], parent: "build" });
    expect(id).toBe("write-docs");
    expect(ids(e)).toBe("design build api web write-docs launch"); // after build's last subtask
    const text = e.toString();
    expect(text).toContain("# Relaunch plan — owned by the web team");
    expect(text).toContain("# rough estimate");
    expect(text).toContain("# launch gate");
    expect(text).toContain("{ id: write-docs, name: Write docs, parent: build, duration: 2d, after: api }");
    validateText(text);
  });

  test("generated ids are unique", () => {
    const e = new ProjectEditor(base);
    expect(e.add({ name: "Design" })).toBe("design-2");
  });

  test("set changes and removes fields", () => {
    const e = new ProjectEditor(base);
    e.set("design", { duration: "5d", progress: 40, notes: null });
    e.set("web", { after: ["api"] });
    const text = e.toString();
    expect(text).toContain("{ id: design, name: Design, duration: 5d, progress: 40 } # rough estimate");
    expect(text).toContain("{ id: web, name: Web app, parent: build, duration: 4d, after: api }");
  });

  test("link adds, replaces and formats dependencies", () => {
    const e = new ProjectEditor(base);
    e.link("design", "launch", "FS", "1d");
    expect(e.toString()).toContain("after: [ build, design+1d ]");
    e.link("api", "web", "FF", "-1d"); // replaces api.SS+2d
    expect(e.toString()).toContain("after: [ design, api.FF-1d ]");
    e.link("design", "web", "SS", "+0d"); // edits in place; zero lag is dropped
    expect(e.toString()).toContain("after: [ design.SS, api.FF-1d ]");
    expect(() => e.link("web", "web")).toThrow(EditError);
  });

  test("unlink removes a dependency and collapses single-item lists", () => {
    const e = new ProjectEditor(base);
    e.unlink("api", "web");
    expect(e.toString()).toContain("{ id: web, name: Web app, parent: build, duration: 4d, after: design }");
    expect(() => e.unlink("launch", "web")).toThrow('"web" does not depend on "launch"');
  });

  test("rename updates parents and dependency references", () => {
    const e = new ProjectEditor(base);
    e.rename("api", "backend-api");
    e.rename("build", "implementation");
    const text = e.toString();
    expect(text).toContain("parent: implementation, duration: 5d");
    expect(text).toContain("after: [ design, backend-api.SS+2d ]");
    expect(text).toContain("after: implementation }");
    validateText(text);
  });

  test("move carries subtasks and re-parents", () => {
    const e = new ProjectEditor(base);
    e.move("build", { before: "design" });
    expect(ids(e)).toBe("build api web design launch");
    e.move("web", { parent: null, after: "launch" });
    expect(ids(e)).toBe("build api design launch web");
    expect(e.toString()).toContain("{ id: web, name: Web app, duration: 4d");
    expect(() => e.move("build", { parent: "api" })).toThrow("under its own subtask");
  });

  test("remove unlinks dependents and requires recursive for summaries", () => {
    const e = new ProjectEditor(base);
    expect(() => e.remove("build")).toThrow("has 2 subtasks");
    const r = e.remove("design");
    expect(r.unlinked).toEqual(["api", "web"]);
    expect(e.toString()).toContain("{ id: web, name: Web app, parent: build, duration: 4d, after: api.SS+2d }");
    const r2 = e.remove("build", { recursive: true });
    expect(r2.removed).toEqual(["build", "api", "web"]);
    expect(ids(e)).toBe("launch");
  });

  test("unknown ids get suggestions", () => {
    const e = new ProjectEditor(base);
    expect(() => e.set("desgin", { duration: "1d" })).toThrow('unknown task "desgin" — did you mean "design"?');
  });

  test("block-style files get block-style tasks", () => {
    const e = new ProjectEditor(`project:\n  name: P\n  start: 2026-11-02\ntasks:\n  - id: a\n    name: A\n    duration: 1d\n`);
    e.add({ name: "B", duration: "2d", after: ["a"] });
    expect(e.toString()).toContain("  - id: b\n    name: B\n    duration: 2d\n    after: a\n");
  });

  test("new fields go in their usual position", () => {
    const e = new ProjectEditor(base);
    e.set("launch", { deadline: "2026-12-11" });
    e.set("design", { parent: "build" });
    const text = e.toString();
    expect(text).toContain("{ id: launch, name: Launch, milestone: true, after: build, deadline: 2026-12-11 }");
    expect(text).toContain("{ id: design, name: Design, parent: build, duration: 3d } # rough estimate");
    const b = new ProjectEditor(`project:\n  name: P\n  start: 2026-11-02\ntasks:\n  - id: g\n    name: G\n  - id: a\n    name: A\n    duration: 1d\n`);
    b.move("a", { parent: "g" });
    expect(b.toString()).toContain("  - id: a\n    name: A\n    parent: g\n    duration: 1d\n");
    validateText(b.toString());
  });

  test("validateText rejects edits that break the plan", () => {
    const e = new ProjectEditor(base);
    e.set("design", { after: ["launch"] }); // launch → build → api → design → launch
    expect(() => validateText(e.toString())).toThrow(/dependency cycle/);
  });
});

describe("diffVersions", () => {
  test("reports inputs, moves, finish delta and criticality", () => {
    const a = validateText(base);
    const e = new ProjectEditor(base);
    e.set("design", { duration: "6d" });
    e.add({ name: "QA", duration: "1d", after: ["web"] });
    const b = validateText(e.toString());
    const d = diffVersions(a, b);
    expect(d.changes.find((c) => c.id === "design")).toMatchObject({ change: "changed", fields: ["duration"], finishDelta: 3 * 480 });
    expect(d.changes.find((c) => c.id === "api")).toMatchObject({ change: "moved", startDelta: 3 * 480 });
    expect(d.added).toBe(1);
    expect(d.finishDelta).toBe(4 * 480); // +3d from design, +1d from the new QA task after web
    expect(summarizeDiff(d, 480)).toBe("Finish +4d · 4 tasks moved · 1 added · 1 edited");
  });

  test("no changes", () => {
    const a = validateText(base);
    expect(summarizeDiff(diffVersions(a, a), 480)).toBe("No changes");
  });
});
