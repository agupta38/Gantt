import type { MTask } from "./engine";

type Row = [id: string, text: string, dur: number, after?: string, progress?: number];
const phase = (id: string, text: string, rows: Row[]): MTask[] => [
  { id, text, type: "summary", dur: 0, preds: [] },
  ...rows.map(([tid, t, dur, after, progress]) => ({
    id: tid,
    text: t,
    type: dur === 0 ? ("milestone" as const) : ("task" as const),
    parent: id,
    dur,
    preds: after ? after.split(",") : [],
    progress: progress ?? 0,
  })),
];

// A realistic small plan, used when n <= 60.
export const demoProject: MTask[] = [
  ...phase("discovery", "Discovery", [
    ["kickoff", "Kickoff workshop", 1, "", 100],
    ["interviews", "Stakeholder interviews", 4, "kickoff", 100],
    ["audit", "Content audit", 3, "kickoff", 60],
    ["brief", "Project brief", 2, "interviews,audit", 20],
    ["brief-ok", "Brief signed off", 0, "brief"],
  ]),
  ...phase("design", "Design", [
    ["ia", "Information architecture", 3, "brief-ok"],
    ["wireframes", "Wireframes", 5, "ia"],
    ["visual", "Visual design", 6, "wireframes"],
    ["design-system", "Design system", 4, "ia"],
    ["design-ok", "Design approved", 0, "visual,design-system"],
  ]),
  ...phase("build", "Build", [
    ["cms", "CMS setup", 3, "brief-ok"],
    ["templates", "Page templates", 8, "design-ok,cms"],
    ["migration", "Content migration", 6, "cms,audit"],
    ["search", "Search & filters", 4, "templates"],
    ["analytics", "Analytics", 2, "templates"],
  ]),
  ...phase("launch", "Launch", [
    ["qa", "QA & accessibility", 5, "search,migration,analytics"],
    ["perf", "Performance pass", 2, "search"],
    ["training", "Editor training", 2, "migration"],
    ["golive", "Go live", 0, "qa,perf,training"],
  ]),
];

// What a simulated agent proposal changes.
export const demoProposal: Record<string, Partial<MTask>> = {
  visual: { dur: 9 },
  migration: { dur: 12 },
};
