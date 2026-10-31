import { describe, expect, test } from "bun:test";
import { loadProject, resourceLoad, schedule } from "../src";

function run(tasks: string) {
  const loaded = loadProject(`project: { name: T, start: 2026-11-02 }
resources:
  alice: { name: Alice }
  bob: { name: Bob, max: 50%, off: [2026-11-04] }
${tasks}`);
  expect(loaded.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return resourceLoad(loaded.project!, schedule(loaded.project!));
}

describe("resourceLoad", () => {
  test("no warnings when within capacity", () => {
    const r = run(`tasks:
  - { id: a, name: A, duration: 2d, assign: [alice] }
  - { id: b, name: B, duration: 2d, after: a, assign: [alice] }`);
    expect(r.diagnostics).toEqual([]);
    expect(r.loads.find((l) => l.resource === "alice")!.days.size).toBe(4);
  });

  test("parallel tasks overload a person; weekend gaps join the range", () => {
    const r = run(`tasks:
  - { id: a, name: A, duration: 5d, constraint: SNET 2026-11-05, assign: [alice] }
  - { id: b, name: B, duration: 3d, constraint: SNET 2026-11-05, assign: [alice@50%] }`);
    expect(r.diagnostics.map((d) => d.message)).toEqual(["alice is overallocated (peak 150%): 2026-11-05..2026-11-09"]);
  });

  test("max units and days off", () => {
    const r = run(`tasks:
  - { id: a, name: A, duration: 3d, assign: [bob@50%] }
  - { id: b, name: B, duration: 1d, assign: [bob@25%] }`);
    expect(r.diagnostics.map((d) => d.message)).toEqual([
      "bob is overallocated (peak 150%): 2026-11-02",
      "bob has work assigned on a day off: 2026-11-04",
    ]);
  });
});
