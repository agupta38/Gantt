#!/usr/bin/env bun
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { Command, Option } from "commander";
import {
  diffVersions,
  EditError,
  EXPORT_FORMATS,
  exportPlan,
  formatDate,
  formatDateTime,
  formatDep,
  importPlan,
  loadProject,
  ProjectEditor,
  resourceLoad,
  schedule,
  slugify,
  summarizeDiff,
  validateText,
  type Committed,
  type DepType,
  type Diagnostic,
  type ExportFormat,
  type TaskFields,
} from "@simplegantt/core";
import { acceptedPath, baseline, CliError, readText, resolveFile, saveAccepted, writeAtomic } from "./files";
import { days, depth, diagnosticLine, diffJson, diffLines, flags, minutesPerDay, table, taskJson } from "./format";
import { AGENT_GUIDE } from "./guide";

type Globals = { file?: string; json?: boolean };

const program = new Command()
  .name("sgantt")
  .description("SimpleGantt: agent-native Gantt charts in a YAML file")
  .version("0.1.0")
  .option("-f, --file <path>", "project file (default: the only *.gantt.yaml here, or $SGANTT_FILE)")
  .option("--json", "machine-readable output")
  .showHelpAfterError();

// ---------- plumbing ----------

let globals: Globals = {};
const out = (s: string): void => void process.stdout.write(s.endsWith("\n") ? s : `${s}\n`);
const json = (v: unknown): void => out(JSON.stringify(v, null, 2));

function run<A extends unknown[]>(fn: (...args: A) => void | Promise<void>) {
  return async (...args: A) => {
    const cmd = args[args.length - 1] as Command;
    globals = cmd.optsWithGlobals() as Globals;
    try {
      await fn(...args);
    } catch (e) {
      const err = e instanceof CliError || e instanceof EditError ? e : null;
      if (!err) throw e;
      const file = safeFile();
      if (globals.json) json({ ok: false, error: err.message, diagnostics: err.diagnostics });
      else {
        process.stderr.write(`error: ${err.message}\n`);
        for (const d of err.diagnostics.filter((d) => d.message !== err.message || d.line))
          process.stderr.write(`  ${file ? diagnosticLine(d, file) : d.message}\n`);
      }
      process.exitCode = 1;
    }
  };
}

const safeFile = () => {
  try {
    return resolveFile(globals.file);
  } catch {
    return undefined;
  }
};

function openProject(): Committed & { file: string } {
  const file = resolveFile(globals.file);
  try {
    return { file, ...validateText(readText(file)) };
  } catch (e) {
    if (e instanceof EditError) throw new CliError(`${basename(file)} is invalid: ${e.message} (run \`sgantt check\`)`, e.diagnostics);
    throw e;
  }
}

function tryValidate(text: string): Committed | null {
  try {
    return validateText(text);
  } catch {
    return null;
  }
}

const allWarnings = (c: Committed): Diagnostic[] => [
  ...c.diagnostics.filter((d) => d.severity === "warning"),
  ...resourceLoad(c.project, c.schedule).diagnostics,
];

/** Apply an edit, validate, write atomically, and report what it did to the schedule. */
function edit(describe: (e: ProjectEditor, before: Committed | null) => string) {
  const file = resolveFile(globals.file);
  const text = readText(file);
  const before = tryValidate(text);
  const editor = new ProjectEditor(text);
  const message = describe(editor, before);
  const after = validateText(editor.toString());
  writeAtomic(file, after.text, text);

  const known = new Set(before ? allWarnings(before).map((d) => d.message) : []);
  const warnings = allWarnings(after).filter((d) => !known.has(d.message));
  const impact = before ? diffVersions(before, after) : null;
  const summary = impact ? summarizeDiff(impact, minutesPerDay(after)) : null;
  if (globals.json) {
    json({ ok: true, message, impact: impact && diffJson(after, impact, summary!), warnings });
    return;
  }
  out(`✓ ${message}`);
  if (summary && summary !== "No changes") out(`  ${summary}`);
  for (const w of warnings) out(`  warning: ${w.message}`);
}

const list = (v?: string | string[]) =>
  v === undefined ? undefined : (Array.isArray(v) ? v : [v]).flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);

function datesOf(c: Committed, id: string) {
  const s = c.schedule.tasks.get(id)!;
  return `${formatDate(s.start)} → ${formatDate(s.finish)}`;
}

// ---------- commands ----------

program
  .command("init")
  .description("create a new project file here")
  .argument("[name]", "project name", basename(process.cwd()))
  .option("--start <date>", "project start date (default: today)")
  .action(
    run((name: string, opts: { start?: string }) => {
      const start = opts.start ?? new Date().toISOString().slice(0, 10);
      const file = resolve(globals.file ?? `${slugify(name)}.gantt.yaml`);
      if (existsSync(file)) throw new CliError(`${basename(file)} already exists`);
      const text = `# SimpleGantt project. Edit with \`sgantt\` or by hand (\`sgantt agent-guide\` documents the syntax).
project:
  name: ${JSON.stringify(name)}
  start: ${start}

# calendars:
#   standard:
#     hours: ["08:00-12:00", "13:00-17:00"]
#     holidays: [2026-12-25]

# resources:
#   alice: { name: Alice }

tasks:
`;
      validateText(text);
      writeAtomic(file, text);
      saveAccepted(file, text);
      if (globals.json) json({ ok: true, file });
      else out(`✓ created ${basename(file)}`);
    }),
  );

program
  .command("add")
  .description("add a task")
  .argument("<name>", "task name")
  .option("--id <id>", "task id (default: derived from the name)")
  .option("--parent <id>", "make it a subtask")
  .option("-d, --duration <duration>", "e.g. 4h, 3d, 2w")
  .option("--after <refs...>", "dependencies, e.g. design api.SS+2d")
  .option("--milestone", "zero-duration milestone")
  .option("--constraint <constraint>", 'e.g. "SNET 2026-11-16"')
  .option("--deadline <date>", "deadline date")
  .option("--assign <assignments>", "e.g. alice,bob@50%")
  .option("--progress <percent>", "% complete")
  .option("--notes <text>", "notes")
  .option("--before <id>", "insert before this task")
  .action(
    run((name: string, o: Record<string, string | string[] | boolean | undefined>) =>
      edit((e) => {
        const fields: TaskFields & { id?: string; name: string } = { name };
        if (o.id) fields.id = String(o.id);
        if (o.parent) fields.parent = String(o.parent);
        if (o.duration) fields.duration = String(o.duration);
        if (o.after) fields.after = list(o.after as string[]);
        if (o.milestone) fields.milestone = true;
        if (o.constraint) fields.constraint = String(o.constraint);
        if (o.deadline) fields.deadline = String(o.deadline);
        if (o.assign) fields.assign = list(String(o.assign));
        if (o.progress !== undefined) fields.progress = Number(o.progress);
        if (o.notes) fields.notes = String(o.notes);
        const id = e.add(fields, o.before ? { before: String(o.before) } : {});
        const c = validateText(e.toString());
        return `added ${id}: ${datesOf(c, id)}`;
      }),
    ),
  );

const SETTABLE = ["name", "duration", "after", "parent", "constraint", "deadline", "progress", "assign", "notes", "milestone", "manual", "start", "finish", "calendar", "id"];

program
  .command("set")
  .description("change task fields: key=value (empty value clears)")
  .argument("<id>", "task id")
  .argument("<assignments...>", `key=value pairs; keys: ${SETTABLE.join(", ")}`)
  .action(
    run((id: string, pairs: string[]) =>
      edit((e) => {
        const fields: TaskFields = {};
        let rename: string | undefined;
        for (const pair of pairs) {
          const eq = pair.indexOf("=");
          if (eq < 1) throw new CliError(`expected key=value, got "${pair}"`);
          const key = pair.slice(0, eq).trim();
          const raw = pair.slice(eq + 1).trim();
          if (!SETTABLE.includes(key)) throw new CliError(`unknown key "${key}" (one of: ${SETTABLE.join(", ")})`);
          if (key === "id") {
            if (!raw) throw new CliError("id cannot be empty");
            rename = raw;
            continue;
          }
          const value =
            raw === ""
              ? null
              : key === "after" || key === "assign"
                ? list(raw)!
                : key === "progress"
                  ? Number(raw.replace(/%$/, ""))
                  : key === "milestone" || key === "manual"
                    ? parseBool(raw)
                    : raw;
          if (key === "name" && value === null) throw new CliError("name cannot be empty");
          (fields as Record<string, unknown>)[key] = value;
        }
        e.set(id, fields);
        if (rename) e.rename(id, rename);
        const finalId = rename ?? id;
        const c = validateText(e.toString());
        return `updated ${finalId}: ${datesOf(c, finalId)}`;
      }),
    ),
  );

function parseBool(s: string): boolean {
  if (/^(true|yes|on|1)$/i.test(s)) return true;
  if (/^(false|no|off|0)$/i.test(s)) return false;
  throw new CliError(`expected true or false, got "${s}"`);
}

program
  .command("link")
  .description("make <to> depend on <from>")
  .argument("<from>", "predecessor")
  .argument("<to>", "successor")
  .addOption(new Option("--type <type>", "link type").choices(["FS", "SS", "FF", "SF"]).default("FS"))
  .option("--lag <duration>", "lag (or lead with -), e.g. 2d, -1d, 1ed, 50%")
  .action(
    run((from: string, to: string, o: { type: DepType; lag?: string }) =>
      edit((e) => {
        e.link(from, to, o.type, o.lag ?? "");
        const c = validateText(e.toString());
        return `linked ${from} → ${to}: ${to} ${datesOf(c, to)}`;
      }),
    ),
  );

program
  .command("unlink")
  .description("remove the dependency of <to> on <from>")
  .argument("<from>")
  .argument("<to>")
  .action(
    run((from: string, to: string) =>
      edit((e) => {
        e.unlink(from, to);
        return `unlinked ${from} → ${to}`;
      }),
    ),
  );

program
  .command("move")
  .description("re-parent or reorder a task (subtasks move with it)")
  .argument("<id>")
  .option("--parent <id>", "new parent")
  .option("--root", "move to the top level")
  .option("--before <id>", "place before this task")
  .option("--after <id>", "place after this task")
  .action(
    run((id: string, o: { parent?: string; root?: boolean; before?: string; after?: string }) =>
      edit((e) => {
        if (o.before && o.after) throw new CliError("use --before or --after, not both");
        if (o.parent && o.root) throw new CliError("use --parent or --root, not both");
        e.move(id, {
          ...(o.parent !== undefined && { parent: o.parent }),
          ...(o.root && { parent: null }),
          ...(o.before !== undefined && { before: o.before }),
          ...(o.after !== undefined && { after: o.after }),
        });
        return `moved ${id}`;
      }),
    ),
  );

program
  .command("rm")
  .description("remove a task and its links")
  .argument("<id>")
  .option("-r, --recursive", "also remove its subtasks")
  .action(
    run((id: string, o: { recursive?: boolean }) =>
      edit((e) => {
        const r = e.remove(id, { recursive: !!o.recursive });
        const extra = r.removed.length > 1 ? ` and ${r.removed.length - 1} subtask${r.removed.length > 2 ? "s" : ""}` : "";
        const links = r.unlinked.length ? `; removed links from ${r.unlinked.join(", ")}` : "";
        return `removed ${id}${extra}${links}`;
      }),
    ),
  );

program
  .command("show")
  .description("project overview, or one task in detail")
  .argument("[id]")
  .action(
    run((id: string | undefined) => {
      const c = openProject();
      if (id) return showTask(c, id);
      const leaves = c.project.tasks.filter((t) => t.kind !== "summary");
      const warnings = allWarnings(c);
      const base = baseline(c.file);
      const baseC = base && tryValidate(base.text);
      const pending = baseC ? summarizeDiff(diffVersions(baseC, c), minutesPerDay(c)) : null;
      const cal = c.project.calendars.get(c.project.calendar)!;
      const totalDays = days(c, cal.workBetween(c.schedule.start, c.schedule.finish));
      if (globals.json)
        return json({
          name: c.project.name,
          start: formatDateTime(c.schedule.start),
          finish: formatDateTime(c.schedule.finish),
          durationDays: +(cal.workBetween(c.schedule.start, c.schedule.finish) / minutesPerDay(c)).toFixed(2),
          tasks: leaves.length,
          summaries: c.project.tasks.length - leaves.length,
          milestones: leaves.filter((t) => t.kind === "milestone").length,
          criticalPath: c.schedule.criticalPath,
          warnings: warnings.length,
          pendingChanges: pending,
        });
      out(c.project.name);
      out(`  ${formatDate(c.schedule.start)} → ${formatDate(c.schedule.finish)} · ${totalDays} · ${leaves.length} tasks`);
      if (c.schedule.criticalPath.length) out(`  critical path: ${c.schedule.criticalPath.join(" → ")}`);
      if (pending && pending !== "No changes") out(`  pending changes (vs ${base!.source}): ${pending} — see \`sgantt diff\``);
      if (warnings.length) out(`  ${warnings.length} warning${warnings.length > 1 ? "s" : ""} — see \`sgantt check\``);
    }),
  );

function showTask(c: Committed & { file: string }, id: string) {
  const t = c.project.tasks.find((x) => x.id === id);
  if (!t) throw new EditError(`unknown task "${id}"`);
  const s = c.schedule.tasks.get(id)!;
  const successors = c.project.tasks.flatMap((x) => x.after.filter((d) => d.from === id).map((d) => formatDep({ ...d, from: x.id }, c.project)));
  const subtasks = c.project.tasks.filter((x) => x.parent === id).map((x) => x.id);
  if (globals.json) return json({ ...taskJson(c, t), successors, subtasks, notes: t.notes ?? null });
  const rows: [string, string][] = [
    ["start", `${formatDateTime(s.start)}   late start  ${formatDateTime(s.lateStart)}`],
    ["finish", `${formatDateTime(s.finish)}   late finish ${formatDateTime(s.lateFinish)}`],
    ["duration", `${days(c, s.duration)} · slack ${days(c, s.totalSlack)} (free ${days(c, s.freeSlack)})`],
    ["progress", `${s.progress}%`],
  ];
  if (t.after.length) rows.push(["after", t.after.map((d) => formatDep(d, c.project)).join(", ")]);
  if (s.reason === "links") rows.push(["driven by", s.drivers.join(", ")]);
  else rows.push(["dates set by", { constraint: `its constraint (${t.constraint.type})`, "project-start": "the project start", manual: "manual dates", rollup: "its subtasks" }[s.reason]]);
  if (successors.length) rows.push(["successors", successors.join(", ")]);
  if (subtasks.length) rows.push(["subtasks", subtasks.join(", ")]);
  if (t.constraint.type !== "ASAP") rows.push(["constraint", taskJson(c, t).constraint!]);
  if (t.deadline !== undefined) rows.push(["deadline", formatDateTime(t.deadline)]);
  if (t.assign.length) rows.push(["assigned", t.assign.map((a) => `${a.resource} ${Math.round(a.units * 100)}%`).join(", ")]);
  if (t.notes) rows.push(["notes", t.notes]);
  const f = flags(t, s);
  out(`${t.id}  ${t.name}${t.parent ? `  (in ${t.parent})` : ""}${f.length ? `  [${f.join(", ")}]` : ""}`);
  for (const [k, v] of rows) out(`  ${k.padEnd(13)}${v}`);
}

program
  .command("list")
  .description("list tasks with computed dates")
  .option("--critical", "only critical tasks")
  .option("--late", "only tasks with negative slack or a missed deadline")
  .option("--resource <id>", "only tasks assigned to this resource")
  .option("--under <id>", "only subtasks of this summary")
  .action(
    run((o: { critical?: boolean; late?: boolean; resource?: string; under?: string }) => {
      const c = openProject();
      const within = (id: string, root: string): boolean => {
        for (let p = c.project.tasks.find((t) => t.id === id)?.parent; p; p = c.project.tasks.find((t) => t.id === p)?.parent) if (p === root) return true;
        return false;
      };
      if (o.under && !c.project.tasks.some((t) => t.id === o.under)) throw new EditError(`unknown task "${o.under}"`);
      const tasks = c.project.tasks.filter((t) => {
        const s = c.schedule.tasks.get(t.id)!;
        const f = flags(t, s);
        if (o.critical && !f.includes("critical")) return false;
        if (o.late && !f.includes("late")) return false;
        if (o.resource && !t.assign.some((a) => a.resource === o.resource)) return false;
        if (o.under && !within(t.id, o.under)) return false;
        return true;
      });
      if (globals.json) return json(tasks.map((t) => taskJson(c, t)));
      if (!tasks.length) return out("no matching tasks");
      const rows = tasks.map((t) => {
        const s = c.schedule.tasks.get(t.id)!;
        return [
          t.id,
          "  ".repeat(depth(c, t)) + t.name,
          formatDate(s.start),
          formatDate(s.finish),
          t.kind === "milestone" ? "0d" : days(c, s.duration),
          t.kind === "summary" ? "" : days(c, s.totalSlack),
          s.progress ? `${s.progress}%` : "",
          flags(t, s).join(" "),
        ];
      });
      out(table(["ID", "NAME", "START", "FINISH", "DUR", "SLACK", "DONE", "FLAGS"], rows));
    }),
  );

program
  .command("check")
  .description("validate the plan: errors, deadline and constraint problems, overallocation")
  .action(
    run(() => {
      const file = resolveFile(globals.file);
      const loaded = loadProject(readText(file));
      const diags = [...loaded.diagnostics];
      if (loaded.project && !diags.some((d) => d.severity === "error")) {
        const s = schedule(loaded.project);
        diags.push(...s.diagnostics);
        if (!s.diagnostics.some((d) => d.severity === "error")) diags.push(...resourceLoad(loaded.project, s).diagnostics);
      }
      const errors = diags.filter((d) => d.severity === "error").length;
      if (globals.json) json({ ok: errors === 0, diagnostics: diags });
      else if (!diags.length) out(`✓ ${basename(file)} is valid`);
      else {
        for (const d of diags) out(diagnosticLine(d, file));
        out(`${errors} error${errors === 1 ? "" : "s"}, ${diags.length - errors} warning${diags.length - errors === 1 ? "" : "s"}`);
      }
      if (errors) process.exitCode = 1;
    }),
  );

program
  .command("diff")
  .description("changes since the accepted version (or git HEAD), with schedule impact")
  .action(
    run(() => {
      const c = openProject();
      const base = baseline(c.file);
      if (!base) throw new CliError("nothing to compare against: no accepted version and no git history (run `sgantt accept` to set one)");
      const b = tryValidate(base.text);
      if (!b) throw new CliError(`the ${base.source} is not a valid plan`);
      const d = diffVersions(b, c);
      const summary = summarizeDiff(d, minutesPerDay(c));
      if (globals.json) return json({ against: base.source, ...diffJson(c, d, summary) });
      out(`${summary}   (vs ${base.source})`);
      if (d.finishDelta) out(`  finish ${formatDate(d.finishBefore)} → ${formatDate(d.finishAfter)}`);
      if (d.newlyCritical.length) out(`  newly critical: ${d.newlyCritical.join(", ")}`);
      for (const line of diffLines(c, d)) out(`  ${line}`);
    }),
  );

program
  .command("accept")
  .description("accept the current plan as the new baseline for `diff` (users only)")
  .action(
    run(() => {
      const c = openProject();
      saveAccepted(c.file, c.text);
      if (globals.json) json({ ok: true, accepted: acceptedPath(c.file) });
      else out("✓ accepted the current plan");
    }),
  );

program
  .command("reject")
  .description("discard changes since the accepted version (users only)")
  .action(
    run(() => {
      const file = resolveFile(globals.file);
      const p = acceptedPath(file);
      if (!existsSync(p)) throw new CliError("no accepted version to restore");
      const current = readText(file);
      const accepted = readText(p);
      if (current === accepted) return globals.json ? json({ ok: true, changed: false }) : out("nothing to reject");
      writeAtomic(file, accepted, current);
      if (globals.json) json({ ok: true, changed: true });
      else out("✓ restored the accepted plan");
    }),
  );

program
  .command("export")
  .description("export the plan for MS Project, Smartsheet, Jira, Asana, Wrike, TeamGantt, Excel, calendars…")
  .addOption(new Option("--format <format>", "file format (default: from -o's extension, else mspdi)").choices(EXPORT_FORMATS.map((f) => f.id)))
  .option("-o, --output <file>", "where to write (default: <project-name>.<ext> here; - for stdout)")
  .option("--list", "list the formats and which apps take them")
  .action(
    run((o: { format?: ExportFormat; output?: string; list?: boolean }) => {
      if (o.list) {
        if (globals.json) return json(EXPORT_FORMATS);
        return out(table(["format", "file", "for"], EXPORT_FORMATS.map((f) => [f.id, `.${f.ext}`, f.apps])));
      }
      const c = openProject();
      const fromExt = o.output && o.output !== "-" ? EXPORT_FORMATS.find((f) => o.output!.toLowerCase().endsWith(`.${f.ext}`))?.id : undefined;
      const format = o.format ?? fromExt ?? "mspdi";
      const r = exportPlan(c, format);
      if (o.output === "-") {
        process.stdout.write(r.data);
        for (const w of r.warnings) process.stderr.write(`warning: ${w}\n`);
        return;
      }
      const target = resolve(o.output ?? r.filename);
      writeFileSync(target, r.data);
      if (globals.json) return json({ ok: true, file: target, format, warnings: r.warnings });
      out(`✓ wrote ${basename(target)} (${EXPORT_FORMATS.find((f) => f.id === format)!.label}; for ${EXPORT_FORMATS.find((f) => f.id === format)!.apps})`);
      for (const w of r.warnings) out(`  note: ${w}`);
    }),
  );

program
  .command("import")
  .description("import MS Project XML, or CSV/Excel from MS Project, Jira, Asana, Wrike, TeamGantt, Smartsheet, monday.com…")
  .argument("<file>", "file to import (.xml, .csv, .xlsx)")
  .option("-o, --output <file>", "new project file to create (default: <file name>.gantt.yaml here)")
  .option("--replace", "replace the current plan instead; shows as a proposal to accept or reject")
  .option("--name <name>", "project name (default: from the file)")
  .option("--force", "overwrite the output file if it exists")
  .action(
    run((input: string, o: { output?: string; replace?: boolean; name?: string; force?: boolean }) => {
      if (!existsSync(input)) throw new CliError(`no such file: ${input}`);
      const bytes = new Uint8Array(readFileSync(input));
      const current = o.replace ? resolveFile(globals.file) : undefined;
      const base = current ? tryValidate(readText(current)) ?? undefined : undefined;
      let r;
      try {
        r = importPlan(basename(input), bytes, { name: o.name, base });
      } catch (e) {
        if (e instanceof EditError) throw e;
        throw new CliError((e as Error).message);
      }
      const what = `${r.committed.project.tasks.length} tasks from ${basename(input)} (${r.flavor && r.flavor !== "generic" ? `${r.flavor} ` : ""}${r.format})`;
      if (current) {
        writeAtomic(current, r.text, readText(current));
        if (globals.json) return json({ ok: true, file: current, format: r.format, flavor: r.flavor, warnings: r.warnings });
        out(`✓ replaced ${basename(current)} with ${what}`);
        out("  pending: review with `sgantt diff` or `sgantt open`, then accept or reject");
      } else {
        const target = resolve(o.output ?? `${slugify(o.name ?? basename(input).replace(/\.[^.]+$/, ""))}.gantt.yaml`);
        if (existsSync(target) && !o.force) throw new CliError(`${basename(target)} already exists (use --force, -o <file>, or --replace to import into the current plan)`);
        writeAtomic(target, r.text);
        saveAccepted(target, r.text);
        if (globals.json) return json({ ok: true, file: target, format: r.format, flavor: r.flavor, warnings: r.warnings });
        out(`✓ created ${basename(target)} with ${what}`);
      }
      for (const w of r.warnings) out(`  note: ${w}`);
    }),
  );

program
  .command("open")
  .description("open the plan in the browser; live-updates as the file changes")
  .option("-p, --port <port>", "port (default: 7311, or any free port if taken)")
  .option("--no-browser", "don't open a browser window")
  .action(
    run(async (o: { port?: string; browser: boolean }) => {
      const file = resolveFile(globals.file);
      const { serve } = await import("./server");
      let server;
      try {
        server = serve({ file, port: Number(o.port ?? 7311) });
      } catch (e) {
        if (o.port || (e as { code?: string }).code !== "EADDRINUSE") throw e;
        server = serve({ file, port: 0 });
      }
      out(`SimpleGantt: ${server.url}  (${basename(file)}; Ctrl+C to stop)`);
      if (o.browser) {
        const cmd = process.platform === "darwin" ? ["open"] : process.platform === "win32" ? ["cmd", "/c", "start", ""] : ["xdg-open"];
        Bun.spawn([...cmd, server.url], { stdout: "ignore", stderr: "ignore" });
      }
      await new Promise(() => {}); // serve until interrupted
    }),
  );

program
  .command("agent-guide")
  .description("print the guide agents need to use sgantt")
  .action(() => out(AGENT_GUIDE));

await program.parseAsync();
