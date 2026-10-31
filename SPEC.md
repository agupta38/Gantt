# SimpleGantt — v1 spec

A fast, local-first Gantt chart tool that agents (Claude Code, Codex, any harness with a shell) and humans edit through the same plain-text project file.

Personal tool. Priorities: **responsive, sleek, intuitive**. Keep it simple — no feature ships if it makes the core loop slower or more confusing.

## Decisions

| Area | Decision |
|---|---|
| Form factor | Local-first: `sgantt open` serves a local web UI. No accounts or sync in v1 (possible later). |
| Users | One human + their agents. Git handles history. |
| Source of truth | `project.gantt.yaml`, **inputs only**. Computed dates are never stored; they're calculated on demand. |
| Agent interface | CLI only (+ a skill/AGENTS.md describing it). Human-readable output by default, `--json` for structured output. |
| Agent edits | Proposals: any file change not made in the UI shows as ghost bars + impact summary; Accept or Reject. |
| Stack | TypeScript everywhere, Bun runtime, `bun build --compile` for a single binary. |
| UI | React + SVAR React Gantt (MIT) as the renderer and interaction layer. Our engine owns scheduling; critical path, slack, ghosts and today line are drawn via `taskTemplate`. Validated by spike: see `spikes/svar-gantt/FINDINGS.md`. |
| Scheduling scope | Core scheduling + calendars & resources (see below). |
| Resources | Simple assignment: duration-driven tasks, resources at % allocation. Overallocation **warnings only** — no leveling. |
| Projects | One file = one project. Resources defined per file. |
| Jira | Import (CSV + REST API) and export files. No ongoing sync. |
| Scale | Built for 10k+ tasks: virtualized rendering, incremental scheduling. |
| Time | Hours internally (8h = 1d via calendar), days shown by default. `4h`, `5d`, `2w` all valid input. |
| Tracking | `% complete` only (`progress: 40`). No baselines, actuals or earned value in v1. |
| Themes | Dark and light from day one, generated from the same surface steps. |
| Name | **SimpleGantt** — CLI `sgantt`, files `*.gantt.yaml`. |

## Architecture

```
project.gantt.yaml          ← humans + agents edit this (inputs only)
        │
   @gantt/core              ← parse/validate, CPM engine, calendars, overallocation, import/export
        │                     pure TS, no I/O — runs in CLI and browser
   ├── sgantt CLI            ← agents + terminal users
   ├── sgantt open           ← Bun server: serves UI, watches file, pushes changes over WebSocket
   └── UI (React)           ← grid + timeline, proposals, resource view
```

The engine runs in the browser too, so dragging a bar recomputes the schedule locally within a frame; the server only writes the file.

## Project file

Flat task list; `parent` defines hierarchy and list order is display order. Flat keeps every task at one indent level, so moves are one-line diffs and agents can't break nesting. CLI writes preserve comments and formatting (`yaml` package Document API).

```yaml
project:
  name: Website relaunch
  start: 2026-11-02
  calendar: standard

calendars:
  standard:
    workdays: [mon, tue, wed, thu, fri]
    hours: ["09:00-13:00", "14:00-18:00"]   # 8h/day
    holidays: [2026-12-25, 2027-01-01]

resources:
  alice: { name: Alice Chen }
  bob:   { name: Bob Ruiz, max: 100%, off: [2026-11-23..2026-11-27] }

tasks:
  - id: design
    name: Design
    duration: 5d
    assign: [alice]

  - id: backend                     # summary task: dates roll up from children
    name: Backend

  - id: api
    name: Build API
    parent: backend
    duration: 10d
    after: design                   # finish-to-start, no lag
    assign: [alice, bob@50%]

  - id: db
    name: Database migration
    parent: backend
    duration: 3d
    after: api.SS+2d                # start-to-start, 2 working days lag
    constraint: SNET 2026-11-16     # start no earlier than

  - id: launch
    name: Launch
    milestone: true
    after: [api, db+1ed]            # 1 elapsed (calendar) day lag
    deadline: 2026-12-11

  - id: press
    name: Press embargo
    manual: true                    # manually scheduled: dates pinned, engine won't move it
    start: 2026-12-14
    finish: 2026-12-15
```

- **Durations:** `4h`, `5d`, `2w` (working time); `3ed` = elapsed days. Milestones have zero duration.
- **Dependencies:** `after: <id>[.FS|.SS|.FF|.SF][±lag]`; FS default. Lag in working time, `ed` for elapsed, `%` of predecessor duration.
- **Constraints:** ASAP (default), ALAP, SNET, SNLT, FNET, FNLT, MSO, MFO. Plus `deadline` (flag, not a constraint), as in MS Project.
- **Resource time off** (`off`) produces overallocation warnings; tasks are scheduled on the project/task calendar (simple model).
- A JSON Schema is generated from the validator so editors autocomplete and agents can self-check.

## Scheduling engine

- Critical path method (CPM): forward/backward pass → early/late start/finish, total/free slack, critical path.
- All date math in working time via calendars (project, optional per-task override).
- All four dependency types, lag/lead, constraints, deadlines, summary rollups, manual tasks.
- Incremental: an edit recomputes only the affected subgraph.
- Validation: cycles, unknown ids, constraint conflicts (reported, not fatal), overallocation.
- Performance budgets: CLI `show` < 100ms on a 1k-task file; single-edit recompute < 16ms at 1k tasks; full recompute < 100ms at 10k.

## CLI

```
sgantt init [name]
sgantt add "Build API" --after design --duration 10d --assign alice --parent backend
sgantt set api duration=12d assign=alice,bob@50%
sgantt link design api --type SS --lag 2d       |  sgantt unlink design api
sgantt move api --parent backend --before db    |  sgantt rm api
sgantt show [id] [--json]                        # computed dates, slack, critical flag
sgantt list [--critical] [--late] [--resource alice] [--json]
sgantt check [--json]                            # schema, cycles, constraint conflicts, overallocation
sgantt diff [--json]                             # pending changes vs accepted (or git HEAD) + schedule impact
sgantt accept | sgantt reject                    # users only: take or discard pending changes
sgantt open                                      # local UI
sgantt import <file.xml|.csv|.xlsx> | sgantt import jira:PROJ
sgantt export --format mspdi|jira-csv|asana-csv|csv|xlsx|ics|pdf|png|json [-o file]
sgantt agent-guide                               # prints the usage guide an agent needs
```

- Text output by default (people and agents both read it fine); `--json` returns exact fields (ids, ISO dates) when an agent needs to parse.
- Non-zero exit and a precise message on invalid input (e.g. `unknown task "apii" — did you mean "api"?`).
- Every write is validated and atomic. Agents may also edit the YAML directly; `sgantt check` validates afterwards.
- Ship `SKILL.md` / `AGENTS.md` snippet so harnesses discover the CLI.

## Proposals (kept simple)

- The UI keeps the last accepted state in `.gantt/accepted.yaml` (gitignored).
- Any file change not made through the UI — agent CLI call, agent direct edit, you in vim — appears as a pending proposal: ghost bars for moved tasks plus a one-line impact summary ("Launch +3d · 2 tasks became critical · bob overallocated Nov 12–14").
- **Accept** updates the snapshot. **Reject** restores the file to it.
- `sgantt diff` prints the same summary so an agent can see the consequences of its change before reporting back.

## UI

- Split view: keyboard-first task grid + timeline. Both equally capable.
- Grid: type to edit, Enter/Esc, Tab / Shift-Tab indent/outdent, arrow navigation, inline duration and predecessor editing.
- Timeline: drag to move, drag edge to resize, drag between bars to link, zoom (day → quarter), today line, critical path highlight, slack bars.
- Command palette (⌘K) for everything; shortcuts shown in it.
- Resource view: per-person load heatmap, overallocations highlighted.
- Proposal banner with Accept / Reject; changed bars highlighted.
- Undo/redo for UI edits. Light/dark themes. Live reload from file.

## Design language

Linear-style minimalism: calm, dense, keyboard-first. Copy the style, not the brand: no Linear name, logo or exact brand palette.

- **Surfaces:** dark-first near-black canvas (~`#08090a`). Elevation comes from brightness steps (canvas → panel → popover), never drop shadows. 1px hairline borders at ~8% white. A matching light theme built from the same steps.
- **Colour:** cool greys plus one indigo accent, used only for selection, focus and the primary action. Status colours are muted: critical = desaturated red, proposal = amber, done = green.
- **Type:** Inter Variable with `cv01`/`ss03`; weights 400 / 510 / 590 (never 700); 13px UI text, 12px secondary. A monospace font (Geist Mono or JetBrains Mono) for IDs, dates and durations.
- **Density:** 32px rows, thin bars (~18px, 4px radius), hairline dependency arrows, no gradients.
- **Motion:** 100–150ms ease-out; nothing bounces.
- **Chrome:** sidebar-free; a single slim top bar, ⌘K palette for everything, shortcuts shown inline.

Prototype: `spikes/svar-gantt` (theme in `src/theme.css`); notes in its FINDINGS.md.

Sources: linear.app/now/how-we-redesigned-the-linear-ui (LCH theme generation, elevation), community token extractions (designmd.cc/benchmarks/linear).

## Import / export

| Format | Direction | Notes |
|---|---|---|
| **MSPDI XML** | import + export | Primary interchange. MS Project 2002+ reads/writes it; Smartsheet imports `.xml`/`.mspdi`; ProjectLibre and MPXJ-based tools read it. |
| Jira CSV | export | Summary, Work item ID, Parent, Due date, link columns (Jira Cloud maps link types like "blocks" at import). |
| Jira | import | CSV, or REST API with a token from env. |
| Asana CSV | export | Asana's newer CSV importer handles dependencies. |
| CSV / XLSX | import + export | Generic; import has column mapping. |
| ICS | export | Milestones/deadlines to calendars. |
| PDF / PNG | export | Rendered chart. |
| JSON | export | Full computed schedule. |
| Primavera P6 XML / XER | later | If needed. |
| ~~MPX~~ | — | Dropped: current MS Project can't open or save MPX. |
| ~~MPP~~ | — | Impossible to write: proprietary; even MPXJ is read-only. |

**Testing exports:** golden-file tests, plus round-trip validation by reading our MSPDI output with MPXJ (Java, dev/CI only — never shipped).

## Not in v1

Accounts/sync · multi-project resource pools · effort-driven scheduling & task types · resource leveling · tracking, baselines, earned value · Jira two-way sync · P6 formats.

## Open questions / spikes

1. ~~SVAR spike~~ **Done: use SVAR.** Ghost bars, critical colouring, slack and today line all render via `taskTemplate`/`highlightTime`. 10k tasks: 200 ms load, 60 fps scroll, 27 ms edit→repaint. We need our own keyboard layer on top (Enter/type to edit, Tab to indent). Details in `spikes/svar-gantt/FINDINGS.md`.
2. ~~Jira start date~~ Resolved: export `Start date` and `Due date` columns as `yyyy-MM-dd`; the importer maps them to Jira's date fields if the date format set in the importer matches.
3. ~~Tracking~~ Decided: `% complete` only.
4. ~~Name~~ Decided: SimpleGantt.
5. **No MS Project or Jira to test against.** MSPDI output is validated by MPXJ round-trips plus opening it in ProjectLibre (free, reads MSPDI). Jira CSV is checked against Atlassian's documented importer format; a free Jira Cloud site is the option if we need a real import test.

## Research notes (verified 2026-10-31)

- MPXJ writes MPX, MSPDI, PMXML, XER, Planner, SDEF; MPP is read-only — mpxj.org/faq, mpxj.org/supported-formats
- MS Project cannot open/save MPX; XML import/export supported — support.microsoft.com "File formats supported by Project desktop"
- Smartsheet imports .mpp/.mpx/.mspdi/.xml, recommends XML over MPP — help.smartsheet.com/articles/504553
- Jira Cloud CSV: parent via Work item ID + Parent, link types mappable — support.atlassian.com/jira-software-cloud/docs/mapping-csv-data-to-jira-fields
- Atlassian: skill + CLI beat MCP (8% faster, 8% fewer tokens, 60% higher usage) — atlassian.com blog "Giving AI agents design system context from the terminal"
- SVAR React Gantt: MIT core (grid, timeline, drag, dependencies, virtualization, 10k demo); critical path/auto-scheduling/calendars/MSP export are PRO — svar.dev, github.com/svar-widgets/react-gantt
- DHTMLX Gantt Community Edition went MIT (v10, 2026); critical path, auto-scheduling, resources are PRO — dhtmlx.com/blog/dhtmlx-gantt-10-0
- Glide Data Grid: MIT, canvas, millions of rows — github.com/glideapps/glide-data-grid
