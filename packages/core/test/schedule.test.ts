import { describe, expect, test } from "bun:test";
import { loadProject, schedule } from "../src";
import { D, plan } from "./helpers";

// 2026-11-02 is a Monday. Standard calendar: Mon–Fri 08:00–12:00, 13:00–17:00.

describe("finish-to-start", () => {
  test("successor starts the next working morning", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 2d }
  - { id: b, name: B, duration: 3d, after: a }`);
    expect(s.at("a")).toBe("2026-11-02T08:00 → 2026-11-03T17:00");
    expect(s.at("b")).toBe("2026-11-04T08:00 → 2026-11-06T17:00");
  });

  test("weekends are skipped", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 4d }
  - { id: b, name: B, duration: 3d, after: a }`);
    expect(s.at("b")).toBe("2026-11-06T08:00 → 2026-11-10T17:00");
  });

  test("lag and lead in working time", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 1d }
  - { id: b, name: B, duration: 1d, after: a+2d }
  - { id: c, name: C, duration: 3d }
  - { id: d, name: D, duration: 1d, after: c-1d }`);
    expect(s.at("b")).toBe("2026-11-05T08:00 → 2026-11-05T17:00");
    expect(s.at("d")).toBe("2026-11-04T08:00 → 2026-11-04T17:00");
  });

  test("elapsed lag runs through the weekend", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 1d, constraint: SNET 2026-11-06 }
  - { id: b, name: B, duration: 1d, after: a+1ed }
  - { id: c, name: C, duration: 1d, after: a+1d }`);
    expect(s.at("b")).toBe("2026-11-09T08:00 → 2026-11-09T17:00"); // Sat 17:00 → next working start
    expect(s.at("c")).toBe("2026-11-10T08:00 → 2026-11-10T17:00");
  });
});

describe("other link types", () => {
  test("start-to-start with lag", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 3d }
  - { id: b, name: B, duration: 2d, after: a.SS+1d }`);
    expect(s.at("b")).toBe("2026-11-03T08:00 → 2026-11-04T17:00");
  });

  test("start-to-start with percent lag", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 4d }
  - { id: b, name: B, duration: 1d, after: a.SS+50% }`);
    expect(s.at("b")).toBe("2026-11-04T08:00 → 2026-11-04T17:00");
  });

  test("finish-to-finish", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 3d }
  - { id: b, name: B, duration: 1d, after: a.FF }`);
    expect(s.at("b")).toBe("2026-11-04T08:00 → 2026-11-04T17:00");
  });

  test("start-to-finish", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 1d, constraint: SNET 2026-11-04 }
  - { id: b, name: B, duration: 2d, after: a.SF }`);
    expect(s.at("b")).toBe("2026-11-02T08:00 → 2026-11-03T17:00");
  });
});

describe("milestones", () => {
  test("sit at the predecessor's finish; successors start next morning", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 2d }
  - { id: m, name: M, milestone: true, after: a }
  - { id: c, name: C, duration: 1d, after: m }`);
    expect(s.at("m")).toBe("2026-11-03T17:00 → 2026-11-03T17:00");
    expect(s.at("c")).toBe("2026-11-04T08:00 → 2026-11-04T17:00");
    expect(s.tasks.get("m")!.critical).toBe(true);
  });

  test("duration 0 makes a milestone", () => {
    const s = plan(`tasks:
  - { id: m, name: M, duration: 0d }`);
    expect(s.at("m")).toBe("2026-11-02T08:00 → 2026-11-02T08:00");
  });
});

describe("critical path and slack", () => {
  test("parallel branches", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 2d }
  - { id: b, name: B, duration: 5d }
  - { id: c, name: C, duration: 1d, after: [a, b] }`);
    expect(s.at("c")).toBe("2026-11-09T08:00 → 2026-11-09T17:00");
    expect(s.criticalPath).toEqual(["b", "c"]);
    expect(s.tasks.get("a")!.totalSlack).toBe(3 * D);
    expect(s.tasks.get("a")!.freeSlack).toBe(3 * D);
    expect(s.tasks.get("b")!.totalSlack).toBe(0);
  });

  test("free slack differs from total slack", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 1d }
  - { id: b, name: B, duration: 1d, after: a }
  - { id: c, name: C, duration: 5d }
  - { id: d, name: D, duration: 1d, after: [b, c] }`);
    expect(s.tasks.get("a")!.totalSlack).toBe(3 * D);
    expect(s.tasks.get("a")!.freeSlack).toBe(0);
    expect(s.tasks.get("b")!.totalSlack).toBe(3 * D);
    expect(s.tasks.get("b")!.freeSlack).toBe(3 * D);
  });
});

describe("constraints", () => {
  test("SNET and FNET push a task later", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 1d, constraint: SNET 2026-11-04 }
  - { id: b, name: B, duration: 2d, constraint: FNET 2026-11-06 }`);
    expect(s.at("a")).toBe("2026-11-04T08:00 → 2026-11-04T17:00");
    expect(s.at("b")).toBe("2026-11-05T08:00 → 2026-11-06T17:00");
  });

  test("MSO wins over predecessors and warns", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 3d }
  - { id: b, name: B, duration: 1d, after: a, constraint: MSO 2026-11-03 }`);
    expect(s.at("b")).toBe("2026-11-03T08:00 → 2026-11-03T17:00");
    expect(s.diagnostics.map((d) => d.message).join()).toContain("past its MSO date");
    expect(s.tasks.get("b")!.critical).toBe(true);
  });

  test("MFO pins the finish", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 2d, constraint: MFO 2026-11-06 }`);
    expect(s.at("a")).toBe("2026-11-05T08:00 → 2026-11-06T17:00");
  });

  test("FNLT gives negative slack when it can't be met", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 5d, constraint: FNLT 2026-11-05 }`);
    expect(s.tasks.get("a")!.totalSlack).toBe(-D);
    expect(s.tasks.get("a")!.critical).toBe(true);
    expect(s.diagnostics.map((d) => d.message).join()).toContain("after its FNLT date");
  });

  test("deadlines tighten late dates and warn when missed", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 2d, deadline: 2026-11-06 }
  - { id: b, name: B, duration: 5d }
  - { id: c, name: C, duration: 5d, deadline: 2026-11-05 }`);
    expect(s.tasks.get("a")!.totalSlack).toBe(3 * D); // bounded by its deadline, not the project finish
    expect(s.tasks.get("c")!.totalSlack).toBe(-D);
    expect(s.diagnostics.map((d) => d.message).join()).toContain("after its deadline");
  });

  test("ALAP uses free slack without moving successors", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 1d, constraint: ALAP }
  - { id: b, name: B, duration: 5d }
  - { id: c, name: C, duration: 1d, after: [a, b] }`);
    expect(s.at("a")).toBe("2026-11-06T08:00 → 2026-11-06T17:00");
    expect(s.at("c")).toBe("2026-11-09T08:00 → 2026-11-09T17:00");
  });
});

describe("summaries", () => {
  test("roll up dates, duration and weighted progress", () => {
    const s = plan(`tasks:
  - { id: phase, name: Phase }
  - { id: a, name: A, parent: phase, duration: 2d, progress: 100 }
  - { id: b, name: B, parent: phase, duration: 3d, after: a }`);
    expect(s.at("phase")).toBe("2026-11-02T08:00 → 2026-11-06T17:00");
    expect(s.tasks.get("phase")!.duration).toBe(5 * D);
    expect(s.tasks.get("phase")!.progress).toBe(40);
  });

  test("links on summaries apply to every task beneath them", () => {
    const s = plan(`tasks:
  - { id: p1, name: P1 }
  - { id: a, name: A, parent: p1, duration: 2d }
  - { id: p2, name: P2, after: p1 }
  - { id: c, name: C, parent: p2, duration: 1d }
  - { id: d, name: D, parent: p2, duration: 2d }
  - { id: x, name: X, duration: 1d, after: p2 }`);
    expect(s.at("c")).toBe("2026-11-04T08:00 → 2026-11-04T17:00");
    expect(s.at("d")).toBe("2026-11-04T08:00 → 2026-11-05T17:00");
    expect(s.at("x")).toBe("2026-11-06T08:00 → 2026-11-06T17:00");
  });

  test("non-FS links on summaries are rejected", () => {
    const loaded = loadProject(`project: { name: T, start: 2026-11-02 }
tasks:
  - { id: p, name: P }
  - { id: a, name: A, parent: p, duration: 1d }
  - { id: b, name: B, duration: 1d, after: p.SS }`);
    const s = schedule(loaded.project!);
    expect(s.diagnostics.find((d) => d.severity === "error")?.message).toContain("must be finish-to-start");
  });
});

describe("manual tasks and calendars", () => {
  test("manual tasks keep their dates; successors follow them", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 5d }
  - { id: m, name: M, manual: true, start: 2026-11-03, finish: 2026-11-04, after: a }
  - { id: b, name: B, duration: 1d, after: m }`);
    expect(s.at("m")).toBe("2026-11-03T08:00 → 2026-11-04T17:00");
    expect(s.at("b")).toBe("2026-11-05T08:00 → 2026-11-05T17:00");
  });

  test("custom calendar with holidays; weekend project start snaps to Monday", () => {
    const s = plan(
      `calendars:
  team: { hours: ["09:00-13:00", "14:00-18:00"], holidays: [2026-11-03] }
tasks:
  - { id: a, name: A, duration: 2d }`,
      "project: { name: T, start: 2026-11-01, calendar: team }",
    );
    expect(s.at("a")).toBe("2026-11-02T09:00 → 2026-11-04T18:00");
  });

  test("a task calendar overrides the project calendar", () => {
    const s = plan(`calendars:
  weekend: { workdays: [sat, sun] }
tasks:
  - { id: a, name: A, duration: 1d, calendar: weekend }`);
    expect(s.at("a")).toBe("2026-11-07T08:00 → 2026-11-07T17:00");
  });

  test("elapsed durations run around the clock", () => {
    const s = plan(`tasks:
  - { id: cure, name: Concrete cures, duration: 2ed, constraint: SNET 2026-11-06 }
  - { id: next, name: Next, duration: 1d, after: cure }`);
    expect(s.at("cure")).toBe("2026-11-06T08:00 → 2026-11-08T08:00");
    expect(s.at("next")).toBe("2026-11-09T08:00 → 2026-11-09T17:00");
  });
});

describe("errors", () => {
  test("dependency cycles are reported with the loop", () => {
    const loaded = loadProject(`project: { name: T, start: 2026-11-02 }
tasks:
  - { id: a, name: A, duration: 1d, after: c }
  - { id: b, name: B, duration: 1d, after: a }
  - { id: c, name: C, duration: 1d, after: b }`);
    const s = schedule(loaded.project!);
    const msg = s.diagnostics.find((d) => d.severity === "error")?.message ?? "";
    expect(msg).toMatch(/dependency cycle: (a → b → c → a|b → c → a → b|c → a → b → c)/);
  });
});

describe("performance", () => {
  test("10k tasks schedule quickly", () => {
    const lines = ["project: { name: Big, start: 2026-11-02 }", "tasks:"];
    for (let g = 0; g < 1000; g++) {
      lines.push(`  - { id: g${g}, name: Group ${g} }`);
      for (let i = 0; i < 9; i++) {
        const prev = i > 0 ? `g${g}-t${i - 1}` : g > 0 ? `g${g - 1}-t8` : "";
        lines.push(`  - { id: g${g}-t${i}, name: Task ${i}, parent: g${g}, duration: ${1 + ((g + i) % 4)}d${prev ? `, after: ${prev}` : ""} }`);
      }
    }
    const t0 = performance.now();
    const loaded = loadProject(lines.join("\n"));
    const t1 = performance.now();
    const s = schedule(loaded.project!);
    const t2 = performance.now();
    console.log(`10k tasks: load ${(t1 - t0).toFixed(0)}ms, schedule ${(t2 - t1).toFixed(0)}ms`);
    expect(s.tasks.size).toBe(10000);
    expect(t2 - t1).toBeLessThan(500);
  });
});

describe("driving predecessors", () => {
  test("the latest predecessor drives; the other has slack", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 1d }
  - { id: b, name: B, duration: 3d }
  - { id: c, name: C, duration: 1d, after: [a, b] }`);
    expect(s.tasks.get("c")!.reason).toBe("links");
    expect(s.tasks.get("c")!.drivers).toEqual(["b"]);
    expect(s.tasks.get("a")!.reason).toBe("project-start");
  });

  test("ties drive together; finish-type links can drive", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 2d }
  - { id: b, name: B, duration: 2d }
  - { id: c, name: C, duration: 1d, after: [a, b] }
  - { id: d, name: D, duration: 1d, after: b.FF }`);
    expect(s.tasks.get("c")!.drivers.sort()).toEqual(["a", "b"]);
    expect(s.tasks.get("d")!.drivers).toEqual(["b"]);
  });

  test("a constraint that wins over links is the reason", () => {
    const s = plan(`tasks:
  - { id: a, name: A, duration: 1d }
  - { id: b, name: B, duration: 1d, after: a, constraint: SNET 2026-11-10 }`);
    expect(s.tasks.get("b")!.reason).toBe("constraint");
    expect(s.tasks.get("b")!.drivers).toEqual([]);
  });

  test("links to summaries report the summary as the driver", () => {
    const s = plan(`tasks:
  - { id: p, name: Phase }
  - { id: a, name: A, parent: p, duration: 2d }
  - { id: b, name: B, duration: 1d, after: p }`);
    expect(s.tasks.get("b")!.drivers).toEqual(["p"]);
  });
});
