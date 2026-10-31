import { isMap, isScalar, isSeq, Pair, parseDocument, type Document, type YAMLMap, type YAMLSeq } from "yaml";
import { parseDep } from "./duration";
import { closest, loadProject, type Diagnostic } from "./load";
import type { DepType, Project } from "./model";
import { schedule, type Schedule } from "./schedule";

/** An edit the user asked for that can't be applied. */
export class EditError extends Error {
  constructor(message: string, readonly diagnostics: Diagnostic[] = []) {
    super(message);
  }
}

/** Task fields as written in YAML. `null` removes the field. */
export interface TaskFields {
  name?: string;
  parent?: string | null;
  duration?: string | null;
  milestone?: boolean | null;
  after?: string[] | null;
  constraint?: string | null;
  deadline?: string | null;
  manual?: boolean | null;
  start?: string | null;
  finish?: string | null;
  progress?: number | null;
  assign?: string[] | null;
  calendar?: string | null;
  notes?: string | null;
}

const FIELD_ORDER = ["id", "name", "parent", "duration", "milestone", "after", "constraint", "deadline", "manual", "start", "finish", "progress", "assign", "calendar", "notes"];
const ANY_UNITS = { hoursPerDay: 8, daysPerWeek: 5 };

/**
 * Edits a project document in place, keeping comments, key order and flow/block style.
 * Callers should validate the result with `commit()`.
 */
export class ProjectEditor {
  readonly doc: Document;

  constructor(text: string) {
    this.doc = parseDocument(text);
    if (this.doc.errors.length) throw new EditError(`the file has YAML errors: ${this.doc.errors[0]!.message.split("\n")[0]}`);
  }

  // ---- reading ----

  private get tasks(): YAMLSeq {
    let seq = this.doc.get("tasks");
    if (!isSeq(seq)) {
      seq = this.doc.createNode([]);
      this.doc.set("tasks", seq);
    }
    const tasks = seq as YAMLSeq;
    if (!tasks.items.length) tasks.flow = false; // `tasks: []` grows into a block list
    return tasks;
  }

  private maps(): YAMLMap[] {
    return this.tasks.items.filter(isMap) as YAMLMap[];
  }

  ids(): string[] {
    return this.maps().map((m) => String(m.get("id")));
  }

  private indexOf(id: string): number {
    const i = this.tasks.items.findIndex((n) => isMap(n) && String(n.get("id")) === id);
    if (i < 0) throw new EditError(unknownTask(id, this.ids()));
    return i;
  }

  private map(id: string): YAMLMap {
    return this.tasks.items[this.indexOf(id)] as YAMLMap;
  }

  private parentOf(id: string): string | undefined {
    const p = this.map(id).get("parent");
    return p === undefined || p === null ? undefined : String(p);
  }

  /** The task and everything beneath it, in file order. */
  private subtree(id: string): string[] {
    const ids = this.ids();
    const inTree = new Set([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const t of ids)
        if (!inTree.has(t) && inTree.has(this.parentOf(t) ?? "")) (inTree.add(t), (grew = true));
    }
    return ids.filter((t) => inTree.has(t));
  }

  private afterList(id: string): string[] {
    const v = this.map(id).get("after");
    if (v === undefined || v === null) return [];
    if (isSeq(v)) return v.items.map((n) => String(isScalar(n) ? n.value : n));
    return String(v).split(",").map((s) => s.trim()).filter(Boolean);
  }

  private setAfter(id: string, list: string[]) {
    const m = this.map(id);
    if (!list.length) m.delete("after");
    else if (list.length === 1) this.put(m, "after", list[0]);
    else this.put(m, "after", this.doc.createNode(list, { flow: true }));
  }

  /** Set a field, inserting new keys at their usual position (id, name, parent, duration, …). */
  private put(m: YAMLMap, key: string, value: unknown) {
    if (m.has(key)) return m.set(key, value);
    const rank = FIELD_ORDER.indexOf(key);
    const at = m.items.findIndex((p) => {
      const r = FIELD_ORDER.indexOf(String(isScalar(p.key) ? p.key.value : p.key));
      return rank >= 0 && r > rank;
    });
    const pair = new Pair(key, value);
    if (at < 0) m.items.push(pair);
    else m.items.splice(at, 0, pair);
  }

  // ---- edits ----

  /** Add a task, returning its id. Subtasks are placed after their parent's existing subtasks. */
  add(fields: TaskFields & { id?: string; name: string }, opts: { before?: string } = {}): string {
    const ids = this.ids();
    const id = fields.id ?? uniqueId(slugify(fields.name), ids);
    if (ids.includes(id)) throw new EditError(`task id "${id}" already exists`);
    if (fields.parent) this.indexOf(fields.parent);

    const flow = this.maps().filter((m) => m.flow).length > this.maps().length / 2;
    const node = this.doc.createNode(ordered({ ...clean(fields), id }), { flow }) as YAMLMap;
    for (const key of ["after", "assign"]) {
      const v: unknown = node.get(key, true);
      if (isSeq(v)) v.flow = true;
    }

    const at = opts.before
      ? this.indexOf(opts.before)
      : fields.parent
        ? this.indexOf(this.subtree(fields.parent).at(-1)!) + 1
        : this.tasks.items.length;
    this.tasks.items.splice(at, 0, node);
    return id;
  }

  /** Change fields; `null` removes one. */
  set(id: string, fields: TaskFields) {
    const m = this.map(id);
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined) continue;
      if (v === null) m.delete(k);
      else if (k === "after") this.setAfter(id, v as string[]);
      else if (Array.isArray(v)) this.put(m, k, this.doc.createNode(v, { flow: true }));
      else this.put(m, k, v);
    }
  }

  /** Change a task's id and every reference to it. */
  rename(id: string, newId: string) {
    const ids = this.ids();
    if (ids.includes(newId)) throw new EditError(`task id "${newId}" already exists`);
    this.map(id).set("id", newId);
    const known = new Set(ids);
    for (const t of ids) {
      const tid = t === id ? newId : t;
      if (this.parentOf(tid) === id) this.put(this.map(tid), "parent", newId);
      const list = this.afterList(tid);
      const next = list.map((ref) => (parseDep(ref, known, ANY_UNITS)?.from === id ? newId + ref.trim().slice(id.length) : ref));
      if (next.some((r, i) => r !== list[i])) this.setAfter(tid, next);
    }
  }

  /** Make `to` depend on `from`, replacing any existing link between them. */
  link(from: string, to: string, type: DepType = "FS", lag = "") {
    this.indexOf(from);
    if (from === to) throw new EditError("a task cannot depend on itself");
    const known = new Set(this.ids());
    const lagText = lag && !/^[+-]/.test(lag) ? `+${lag}` : lag;
    const ref = `${from}${type === "FS" ? "" : `.${type}`}${/^[+-]0+(\.0+)?[a-z%]*$/i.test(lagText) ? "" : lagText}`;
    // Editing an existing link keeps its place in the list.
    const list = this.afterList(to);
    const at = list.findIndex((r) => parseDep(r, known, ANY_UNITS)?.from === from);
    if (at >= 0) list[at] = ref;
    else list.push(ref);
    this.setAfter(to, list);
  }

  /** Remove the link from `from` to `to`. */
  unlink(from: string, to: string) {
    const known = new Set(this.ids());
    const list = this.afterList(to);
    const next = list.filter((ref) => parseDep(ref, known, ANY_UNITS)?.from !== from);
    if (next.length === list.length) throw new EditError(`"${to}" does not depend on "${from}"`);
    this.setAfter(to, next);
  }

  /** Move a task (with its subtasks) under a new parent and/or next to another task. */
  move(id: string, opts: { parent?: string | null; before?: string; after?: string }) {
    const block = this.subtree(id);
    const target = opts.before ?? opts.after;
    if (target !== undefined && block.includes(target)) throw new EditError(`cannot place "${id}" next to its own subtask "${target}"`);
    if (opts.parent && block.includes(opts.parent)) throw new EditError(`cannot move "${id}" under its own subtask "${opts.parent}"`);
    if (opts.parent) this.indexOf(opts.parent);

    const newParent = opts.parent !== undefined ? opts.parent : target !== undefined ? this.parentOf(target) ?? null : this.parentOf(id) ?? null;
    if (newParent === null) this.map(id).delete("parent");
    else this.put(this.map(id), "parent", newParent);

    const nodes = block.map((t) => this.map(t));
    for (const n of nodes) this.tasks.items.splice(this.tasks.items.indexOf(n), 1);
    let at: number;
    if (opts.before !== undefined) at = this.indexOf(opts.before);
    else if (opts.after !== undefined) at = this.indexOf(this.subtree(opts.after).at(-1)!) + 1;
    else if (newParent) {
      const siblings = this.subtree(newParent);
      at = this.indexOf(siblings.at(-1)!) + 1;
    } else at = this.tasks.items.length;
    this.tasks.items.splice(at, 0, ...nodes);
  }

  /** Remove a task and every link to it. Returns the ids of tasks whose links were removed. */
  remove(id: string, opts: { recursive?: boolean } = {}): { removed: string[]; unlinked: string[] } {
    const block = this.subtree(id);
    if (block.length > 1 && !opts.recursive)
      throw new EditError(`"${id}" has ${block.length - 1} subtask${block.length > 2 ? "s" : ""}; remove recursively to delete them too`);
    const known = new Set(this.ids());
    const gone = new Set(block);
    const unlinked: string[] = [];
    for (const t of this.ids()) {
      if (gone.has(t)) continue;
      const list = this.afterList(t);
      const next = list.filter((ref) => !gone.has(parseDep(ref, known, ANY_UNITS)?.from ?? ""));
      if (next.length !== list.length) (this.setAfter(t, next), unlinked.push(t));
    }
    for (const t of block) this.tasks.items.splice(this.indexOf(t), 1);
    return { removed: block, unlinked };
  }

  toString(): string {
    return this.doc.toString({ lineWidth: 0 });
  }
}

export interface Committed {
  text: string;
  project: Project;
  schedule: Schedule;
  diagnostics: Diagnostic[];
}

/** Validate edited text: load + schedule must succeed, or the edit is rejected with the diagnostics. */
export function validateText(text: string): Committed {
  const loaded = loadProject(text);
  const errors = loaded.diagnostics.filter((d) => d.severity === "error");
  if (!loaded.project || errors.length) throw new EditError(errors[0]?.message ?? "invalid project", loaded.diagnostics);
  const s = schedule(loaded.project);
  const schedErrors = s.diagnostics.filter((d) => d.severity === "error");
  if (schedErrors.length) throw new EditError(schedErrors[0]!.message, s.diagnostics);
  return { text, project: loaded.project, schedule: s, diagnostics: [...loaded.diagnostics, ...s.diagnostics] };
}

export function slugify(name: string): string {
  const s = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/, "");
  return s || "task";
}

function uniqueId(base: string, ids: string[]): string {
  if (!ids.includes(base)) return base;
  for (let i = 2; ; i++) if (!ids.includes(`${base}-${i}`)) return `${base}-${i}`;
}

function clean(fields: TaskFields): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null) continue;
    if (k === "after" && Array.isArray(v)) {
      if (v.length) out[k] = v.length === 1 ? v[0] : v;
    } else out[k] = v;
  }
  return out;
}

function ordered(obj: Record<string, unknown>): Record<string, unknown> {
  const keys = Object.keys(obj).sort((a, b) => FIELD_ORDER.indexOf(a) - FIELD_ORDER.indexOf(b));
  return Object.fromEntries(keys.map((k) => [k, obj[k]]));
}

function unknownTask(id: string, ids: string[]): string {
  const near = closest(id, ids);
  return `unknown task "${id}"${near ? ` — did you mean "${near}"?` : ""}`;
}
