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
