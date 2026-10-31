import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { Diagnostic } from "@simplegantt/core";

/** A failure to report to the user: message plus any diagnostics, exit code 1. */
export class CliError extends Error {
  constructor(message: string, readonly diagnostics: Diagnostic[] = []) {
    super(message);
  }
}

const PROJECT_FILE = /\.gantt\.ya?ml$/;

/** --file, then $SGANTT_FILE, then the only *.gantt.yaml in the current directory. */
export function resolveFile(explicit?: string): string {
  const given = explicit ?? process.env.SGANTT_FILE;
  if (given) {
    const p = resolve(given);
    if (!existsSync(p)) throw new CliError(`no such file: ${given}`);
    return p;
  }
  const found = readdirSync(process.cwd()).filter((f) => PROJECT_FILE.test(f));
  if (found.length === 1) return resolve(found[0]!);
  if (!found.length) throw new CliError("no *.gantt.yaml in this directory; run `sgantt init` or pass --file <path>");
  throw new CliError(`several project files here (${found.join(", ")}); pass --file <path>`);
}

export const readText = (file: string) => readFileSync(file, "utf8");

/** Write via rename so readers never see a half-written file; refuse if someone else changed it meanwhile. */
export function writeAtomic(file: string, text: string, expectedCurrent?: string) {
  if (expectedCurrent !== undefined && existsSync(file) && readText(file) !== expectedCurrent)
    throw new CliError(`${basename(file)} changed while this command was running; run it again`);
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

/** The last accepted version lives beside the project: .gantt/<name>.accepted.yaml */
export function acceptedPath(file: string): string {
  return join(dirname(file), ".gantt", basename(file).replace(PROJECT_FILE, "") + ".accepted.yaml");
}

export function saveAccepted(file: string, text: string) {
  const p = acceptedPath(file);
  mkdirSync(dirname(p), { recursive: true });
  writeAtomic(p, text);
}

/** What changes are measured against: the accepted snapshot, else the committed version in git. */
export function baseline(file: string): { text: string; source: string } | null {
  const p = acceptedPath(file);
  if (existsSync(p)) return { text: readText(p), source: "accepted version" };
  const dir = dirname(file);
  const top = Bun.spawnSync(["git", "-C", dir, "rev-parse", "--show-toplevel"]);
  if (top.exitCode !== 0) return null;
  const rel = relative(top.stdout.toString().trim(), file);
  const show = Bun.spawnSync(["git", "-C", dir, "show", `HEAD:${rel}`]);
  return show.exitCode === 0 ? { text: show.stdout.toString(), source: "git HEAD" } : null;
}
