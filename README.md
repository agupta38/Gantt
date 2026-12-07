# SimpleGantt

Fast, local-first Gantt charts that people and coding agents edit through the same plain-text file.

- **One YAML file** (`*.gantt.yaml`) holds the plan's inputs: tasks, durations, dependencies, constraints, calendars, resources. Dates, slack and the critical path are computed.
- **`sgantt` CLI** for agents and terminals: validated edits that report their schedule impact, `--json` everywhere, and `sgantt agent-guide` for harnesses like Claude Code and Codex.
- **Browser UI** (`sgantt open`): a keyboard-first grid and timeline that live-update as the file changes. Agent edits appear as proposals you accept or reject.
- **MS Project-style scheduling**: working-time calendars, FS/SS/FF/SF links with lag, constraints, deadlines, summaries, milestones, critical path.

## Quick start

Requires [Bun](https://bun.sh).

```sh
bun install
bun run build                    # → dist/sgantt (single binary, UI included)

cd example
../dist/sgantt show              # overview and critical path
../dist/sgantt list              # tasks with computed dates
../dist/sgantt open              # browser UI at http://localhost:7311
```

Start your own plan with `sgantt init "My project"`, then `sgantt add "Design" -d 5d`, and so on.

## Working in the UI

- **Create tasks:** click **+ New task** in the toolbar for a top-level task, or the **+** beside a row to insert a sibling below it. Enter a name and press Enter; new tasks default to one working day. `N` also opens task creation after the selected row.
- **Reorder:** drag a task row and drop above or below another row. Summary tasks carry their subtasks; the moved task adopts the target row’s parent. Press `Esc` to cancel. `⌥↑`/`⌥↓` move within a parent, and `Tab`/`⇧Tab` indent/outdent. All changes are validated and support undo (`⌘Z`/`Ctrl+Z`).
- **Grid:** select a row, then `Enter`/`F2` to edit the cell, type to replace it, `←`/`→` to pick the column, `Esc` to cancel. `Tab`/`⇧Tab` indent/outdent, `⌥↑`/`⌥↓` move.
- **Dependencies:** drag from a bar's start/end dot onto another bar (drop on the bar for its start, or on its dot). Click any arrow to change its type (`1`–`4`), lag (`L`), or remove it (`⌫`).
- **Details drawer:** select a task to see *why* it starts when it does (driving predecessor, constraint, or project start), what it waits on, what it blocks, and how much it can slip. A dragged bar pins a "start no earlier than" date; **Remove pin** hands control back to dependencies.
- **Task path:** the selected task's driving chain, predecessors and successors are highlighted on the chart (`P` toggles).

## Import and export

| Format | `--format` | Goes to |
|---|---|---|
| Microsoft Project XML | `mspdi` | MS Project, Smartsheet, Primavera P6, ProjectLibre, GanttProject |
| Excel | `xlsx` | Excel, monday.com, Smartsheet, ClickUp, Google Sheets |
| CSV | `csv` | ClickUp, monday.com, Notion, Airtable, any spreadsheet |
| Jira CSV | `jira-csv` | Jira Cloud / Data Center CSV importer (Epic › Task › Sub-task, "Blocks" links) |
| Asana CSV | `asana-csv` | Asana CSV importer (sections, subtasks, blocked-by) |
| TeamGantt CSV | `teamgantt-csv` | TeamGantt WBS import |
| Wrike Excel | `wrike-xlsx` | Wrike Excel import (`depends on` codes like `5FS+3d`) |
| iCalendar | `ics` | Milestones, deadlines and phases in any calendar |
| JSON | `json` | The computed schedule, for scripts and agents |

```sh
sgantt export --format mspdi          # or -o plan.xlsx (format from the extension)
sgantt import plan.xml                # MS Project XML, or CSV/Excel from MS Project, Jira, Asana, Wrike, TeamGantt…
sgantt import tickets.csv --replace   # into the current plan, as a proposal to accept or reject
```

In the UI: **Export** in the top bar, or drop a file anywhere to import it. Imports into an open plan keep its task ids (matched by name), calendar and name, and arrive as a proposal. MS Project's binary `.mpp` can't be read by any open tool; save it as XML first.

`scripts/verify-mspdi.sh [plan.gantt.yaml]` checks our MS Project XML with [MPXJ](https://www.mpxj.org) (the reader behind ProjectLibre and GanttProject): it must read the file, and MPXJ's MS Project scheduler must reproduce our dates. It downloads a JRE and MPXJ into `~/.cache` on first run.

## Layout

| Path | What |
|---|---|
| `packages/core` | File format, scheduling engine, edit layer, diff |
| `packages/cli` | `sgantt` CLI and the local server behind `sgantt open` |
| `packages/ui` | Browser UI (React + SVAR Gantt) |
| `example/` | A sample plan |
| `spikes/` | Throwaway experiments and their findings |
| `SPEC.md` | v1 spec and decisions |

## Development

```sh
bun test            # all tests
bun run typecheck
bun packages/cli/src/main.ts open   # run from source
```
