/** Printed by `sgantt agent-guide`; also the body of the SimpleGantt skill for agent harnesses. */
export const AGENT_GUIDE = `# SimpleGantt — guide for agents

A project plan lives in one YAML file (\`*.gantt.yaml\`). It holds inputs only:
tasks, durations, dependencies, constraints, calendars, resources. Dates, slack and
the critical path are computed by \`sgantt\`; never write computed dates into the file.

## Rules
- Prefer \`sgantt\` commands over editing the YAML: every command validates the plan
  and refuses edits that would break it, leaving the file untouched.
- If you do edit the YAML directly, run \`sgantt check\` afterwards and fix every error.
- Add \`--json\` to any command for machine-readable output (dates are local wall-clock
  ISO times like 2026-11-02T08:00; durations and slack are in working days).
- Your edits are proposals: the user reviews them. Run \`sgantt diff\` before reporting
  back and include its one-line summary. Never run \`sgantt accept\` or \`sgantt reject\`
  unless the user asks you to.

## Reading
  sgantt show                      overview: dates, critical path, pending changes
  sgantt show <id>                 one task: dates, slack, links, assignments, and what
                                   drives its dates ("driven by" = the predecessors that
                                   set them; to pull a task earlier, shorten or re-link those)
  sgantt list [--critical] [--late] [--resource <id>] [--under <id>]
  sgantt check                     errors and warnings (deadlines, overallocation)
  sgantt diff                      changes since the last accepted version

## Editing
  sgantt add "<name>" [--id <id>] [--parent <id>] [--duration 3d] [--after <ref>...]
                      [--milestone] [--constraint "SNET 2026-11-16"] [--deadline <date>]
                      [--assign alice,bob@50%] [--progress 40] [--before <id>]
  sgantt set <id> key=value ...    keys: name duration after parent constraint deadline
                                   progress assign notes milestone manual start finish
                                   calendar id (renames and updates references); key= clears
  sgantt link <from> <to> [--type FS|SS|FF|SF] [--lag 2d]
  sgantt unlink <from> <to>
  sgantt move <id> [--parent <id> | --root] [--before <id> | --after <id>]
  sgantt rm <id> [--recursive]

## Import and export
  sgantt export --list             formats and which apps take them
  sgantt export --format mspdi     MS Project XML: MS Project, Smartsheet, Primavera P6,
                                   ProjectLibre, GanttProject (keeps calendars and links)
  sgantt export --format jira-csv|asana-csv|teamgantt-csv|wrike-xlsx|xlsx|csv|ics|json [-o file]
  sgantt import <file>             .xml (MS Project) or CSV/Excel from MS Project, Jira, Asana,
                                   Wrike, TeamGantt, Smartsheet…; creates <name>.gantt.yaml
  sgantt import <file> --replace   replace the current plan as a proposal for the user to review
- Binary .mpp can't be read: ask the user to save it from MS Project as XML.
- Report the notes printed by export/import; they say what a format can't carry.

## Syntax
- Durations: 4h, 5d, 2w, 1.5d; elapsed (around the clock): 3ed. 1d = 8h by default.
- Dependency refs (\`after\`): \`api\` (finish-to-start), \`api.SS\`, \`api.FF\`, \`api.SF\`,
  with lag \`api+2d\`, lead \`api-1d\`, elapsed \`api+1ed\`, percent \`api.SS+50%\`.
- Constraints: ASAP (default), ALAP, or SNET/SNLT/FNET/FNLT/MSO/MFO plus a date.
  Prefer dependencies; use constraints only for real external dates.
- Dates: 2026-11-16 or 2026-11-16T13:00. A date alone means the start of that day's
  work (or the end of it for finish-type dates and deadlines).
- Hierarchy: \`parent: <id>\`. Tasks with subtasks are summaries; they take their dates
  from their subtasks and must not have a duration.
- Milestones: \`milestone: true\` or a 0d duration.
- Manually scheduled tasks: \`manual: true\` with \`start\` (and \`finish\` or \`duration\`);
  the engine never moves them.

## File shape
  project: { name: Website relaunch, start: 2026-11-02 }
  calendars:
    standard: { hours: ["08:00-12:00", "13:00-17:00"], holidays: [2026-12-25] }
  resources:
    alice: { name: Alice Chen }
  tasks:
    - { id: design, name: Design, duration: 5d, assign: [alice] }
    - { id: build, name: Build }
    - { id: api, name: Build API, parent: build, duration: 10d, after: design }
    - { id: launch, name: Launch, milestone: true, after: build, deadline: 2026-12-11 }
`;
