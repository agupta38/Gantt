import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "../src/server";

const PLAN = `project: { name: T, start: 2026-11-02 }
tasks:
  - { id: a, name: A, duration: 1d }
`;

let dir: string;
let file: string;
let server: ReturnType<typeof serve>;
let base: string;

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sgantt-srv-"));
  file = join(dir, "t.gantt.yaml");
  writeFileSync(file, PLAN);
  server = serve({ file, port: 0 });
  base = server.url.replace(/\/$/, "");
});
afterAll(() => {
  server.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("sgantt open server", () => {
  test("creates an accepted snapshot and serves state", async () => {
    expect(existsSync(join(dir, ".gantt", "t.accepted.yaml"))).toBe(true);
    const s = await (await fetch(`${base}/api/state`)).json();
    expect(s).toMatchObject({ file: "t.gantt.yaml", text: PLAN, accepted: PLAN });
  });

  test("writes validated text, optionally accepting it", async () => {
    const next = PLAN.replace("1d", "2d");
    const r = await post("/api/write", { text: next, base: PLAN, accept: true });
    expect(r.status).toBe(200);
    expect(readFileSync(file, "utf8")).toBe(next);
    expect((await r.json()).accepted).toBe(next);
  });

  test("refuses stale writes and invalid plans", async () => {
    const cur = readFileSync(file, "utf8");
    expect((await post("/api/write", { text: cur, base: "stale" })).status).toBe(409);
    const bad = await post("/api/write", { text: cur.replace("2d", "soon"), base: cur });
    expect(bad.status).toBe(422);
    expect((await bad.json()).error).toContain('invalid duration "soon"');
    expect(readFileSync(file, "utf8")).toBe(cur);
  });

  test("reject restores the accepted version", async () => {
    const cur = readFileSync(file, "utf8");
    writeFileSync(file, cur.replace("2d", "5d")); // e.g. an agent's edit
    expect((await post("/api/reject", {})).status).toBe(200);
    expect(readFileSync(file, "utf8")).toBe(cur);
  });

  test("blocks other origins", async () => {
    const r = await post("/api/reject", {}, { origin: "http://evil.example" });
    expect(r.status).toBe(403);
  });

  test("serves the UI page", async () => {
    const r = await fetch(`${base}/`);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("<title>SimpleGantt</title>");
  });

  test("exports a download with warnings", async () => {
    const r = await fetch(`${base}/api/export?format=jira-csv`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-disposition")).toBe('attachment; filename="t-jira.csv"');
    expect(await r.text()).toContain("Work item ID");
    expect(JSON.parse(decodeURIComponent(r.headers.get("x-sgantt-warnings")!))).toBeArray();
    expect((await fetch(`${base}/api/export?format=nope`)).status).toBe(400);
  });

  test("imports a file as a pending proposal; reject restores", async () => {
    const before = readFileSync(file, "utf8");
    const csv = "Name,Start,Finish,Predecessors\nDesign,2026-11-02,2026-11-04,\nBuild,2026-11-05,2026-11-10,1\n";
    const r = await fetch(`${base}/api/import`, { method: "POST", headers: { "x-filename": "plan.csv" }, body: csv });
    expect(r.status).toBe(200);
    const s = await r.json();
    expect(s.tasks).toBe(2);
    expect(s.accepted).toBe(before); // not accepted: shows as a proposal
    expect(readFileSync(file, "utf8")).toContain("after: design");
    const bad = await fetch(`${base}/api/import`, { method: "POST", headers: { "x-filename": "plan.mpp" }, body: "x" });
    expect(bad.status).toBe(422);
    expect((await bad.json()).error).toContain("Save As");
    await post("/api/reject", {});
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  test("import refuses other origins", async () => {
    const r = await fetch(`${base}/api/import`, { method: "POST", headers: { "x-filename": "a.csv", origin: "https://evil.example" }, body: "Name\nA\n" });
    expect(r.status).toBe(403);
  });
});
