import { useEffect, useMemo, useRef, useState } from "react";
import { formatDuration, type Committed, type Dep, type DepType, type Task } from "@simplegantt/core";
import { LINK_TYPES, lagText, RELATION } from "./deps";

type Fields = Record<string, unknown>;

interface Props {
  c: Committed;
  taskId: string;
  onClose: () => void;
  onSave: (id: string, fields: Fields) => void;
  onJump: (id: string) => void;
  /** `to` waits on `from`. */
  onLink: (from: string, to: string, type: DepType, lag?: string) => void;
  onUnlink: (from: string, to: string) => void;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const day = (m: number) => {
  const d = new Date(m * 60000);
  return `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
};
/** A finish at 00:00 means the work ended the evening before. */
const endDay = (m: number) => day(m % 1440 === 0 ? m - 1 : m);

/** Has the predecessor done what this link needs? (Finish-type links need it finished; start-type, started.) */
function met(dep: Dep, predProgress: number) {
  return dep.type === "FS" || dep.type === "FF" ? predProgress >= 100 : predProgress > 0;
}

export function DetailDrawer({ c, taskId, onClose, onSave, onJump, onLink, onUnlink }: Props) {
  const t = c.project.tasks.find((x) => x.id === taskId);
  const s = c.schedule.tasks.get(taskId);
  const byId = useMemo(() => new Map(c.project.tasks.map((x) => [x.id, x])), [c]);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  useEffect(() => setEditing(null), [taskId]);

  const succs = useMemo(() => c.project.tasks.filter((x) => x.after.some((d) => d.from === taskId)), [c, taskId]);
  if (!t || !s) return null;

  const perDay = c.project.hoursPerDay * 60;
  const days = (m: number) => Math.round((m / perDay) * 10) / 10;
  const startEdit = (field: string, value: string) => (setEditing(field), setDraft(value));
  const commit = (field: string, value: unknown, current: unknown) => {
    setEditing(null);
    if (String(value ?? "") !== String(current ?? "")) onSave(t.id, { [field]: value });
  };
  const late = s.totalSlack < 0 || (t.deadline !== undefined && s.finish > t.deadline);
  const kind = t.kind === "summary" ? "Summary" : t.kind === "milestone" ? "Milestone" : "Task";
  const name = (id: string) => byId.get(id)?.name ?? id;

  // ---- why this date ----
  let why: React.ReactNode;
  if (s.reason === "links" && s.drivers.length) {
    const ds = t.after.filter((d) => s.drivers.includes(d.from));
    why = (
      <>
        {ds.map((d, i) => (
          <span key={d.from}>
            {i > 0 ? (i === ds.length - 1 ? " and " : ", ") : ""}
            {d.type[1] === "S" ? "Starts" : "Finishes"} {lagText(d, c) ? `${lagText(d, c)} ` : ""}after{" "}
            <button className="sg-link-btn" onClick={() => onJump(d.from)}>{name(d.from)}</button> {d.type[0] === "F" ? "finishes" : "starts"}
          </span>
        ))}
        {ds.length === 0 ? <>Driven by {s.drivers.map(name).join(", ")} (via a parent's link)</> : null}
      </>
    );
  } else if (s.reason === "constraint") {
    const ct = t.constraint;
    why = (
      <>
        {ct.type === "ALAP" ? "As late as possible" : <>Pinned by a constraint: <b>{ct.type}</b>{ct.date !== undefined ? ` ${day(ct.date)}` : ""}</>}
        <button className="sg-chip-sm" onClick={() => onSave(t.id, { constraint: null })} title="Let dependencies decide the date">
          Remove pin
        </button>
      </>
    );
  } else if (s.reason === "manual") why = <>Manually scheduled: these dates won't move</>;
  else if (s.reason === "rollup") why = <>Spans its subtasks</>;
  else why = <>Starts at the project start (nothing it waits on)</>;

  // ---- slack summary ----
  const slipLine = s.critical ? (
    <>On the critical path: any delay moves the project finish ({endDay(c.schedule.finish)}).</>
  ) : (
    <>
      Can slip <b>{days(Math.max(0, s.freeSlack))}d</b> before delaying anything, <b>{days(s.totalSlack)}d</b> before the finish moves.
    </>
  );

  return (
    <aside className="sg-drawer" aria-label="Task details">
      <header className="sg-drawer-head">
        <div className="sg-drawer-title">
          <span className="sg-drawer-kicker">
            {kind} · <span className="mono">{t.id}</span>
          </span>
          {editing === "name" ? (
            <input
              autoFocus
              className="sg-drawer-input sg-drawer-input--title"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onFocus={(e) => e.target.select()}
              onBlur={() => commit("name", draft.trim() || t.name, t.name)}
              onKeyDown={(e) => (e.key === "Enter" ? e.currentTarget.blur() : e.key === "Escape" ? (e.stopPropagation(), setEditing(null)) : null)}
            />
          ) : (
            <button className="sg-drawer-name" onClick={() => startEdit("name", t.name)} title="Rename">
              {t.name}
            </button>
          )}
          <span className="sg-drawer-when">
            {day(s.start)}
            {t.kind !== "milestone" ? ` → ${endDay(s.finish)}` : ""} · {formatDuration({ minutes: s.duration, elapsed: t.duration.elapsed }, c.project)}
          </span>
        </div>
        <button className="sg-drawer-close" onClick={onClose} aria-label="Close details" title="Close (Esc)">
          ✕
        </button>
      </header>

      <div className="sg-drawer-meta">
        {s.critical ? <span className="sg-badge is-critical">Critical</span> : <span className="sg-badge">{days(s.totalSlack)}d slack</span>}
        {late ? <span className="sg-badge is-late">{t.deadline !== undefined && s.finish > t.deadline ? "Misses deadline" : "Late"}</span> : null}
        {s.progress >= 100 ? <span className="sg-badge is-done">Done</span> : s.progress > 0 ? <span className="sg-badge">{s.progress}% done</span> : null}
      </div>

      <section className="sg-drawer-section sg-why">
        <div className="sg-drawer-label">Why this date</div>
        <div className="sg-why-text">{why}</div>
        <div className="sg-why-slip">{slipLine}</div>
      </section>

      <DepList
        title="Waiting on"
        empty="Nothing: it can start right away."
        rows={t.after.map((d) => ({ id: d.from, dep: d }))}
        c={c}
        task={t}
        drivers={s.drivers}
        direction="pred"
        onJump={onJump}
        onRetype={(d, type, lag) => onLink(d.from, t.id, type, lag)}
        onRemove={(d) => onUnlink(d.from, t.id)}
        onAdd={(id) => onLink(id, t.id, "FS")}
      />
      <DepList
        title="Blocks"
        empty="Nothing waits on this task."
        rows={succs.map((x) => ({ id: x.id, dep: x.after.find((d) => d.from === t.id)! }))}
        c={c}
        task={t}
        drivers={[]}
        direction="succ"
        onJump={onJump}
        onRetype={(d, type, lag, other) => onLink(t.id, other, type, lag)}
        onRemove={(_d, other) => onUnlink(t.id, other)}
        onAdd={(id) => onLink(t.id, id, "FS")}
      />

      <section className="sg-drawer-section">
        <div className="sg-drawer-label">Progress{t.kind === "summary" ? " · from subtasks" : ""}</div>
        <div className="sg-drawer-progress">
          <div className="sg-drawer-bar">
            <div className="sg-drawer-barFill" style={{ width: `${s.progress}%` }} />
          </div>
          <span className="sg-drawer-progressPct">{s.progress}%</span>
        </div>
        {t.kind === "task" ? (
          <div className="sg-drawer-pctRow">
            {[0, 25, 50, 75, 100].map((p) => (
              <button key={p} className={"sg-drawer-pct" + (s.progress === p ? " is-active" : "")} onClick={() => commit("progress", p, t.progress)}>
                {p}%
              </button>
            ))}
          </div>
        ) : null}
      </section>

      <div className="sg-drawer-grid">
        <div className="sg-drawer-field">
          <div className="sg-drawer-label">Duration</div>
          {t.kind !== "task" ? (
            <div className="sg-drawer-value mono">{t.kind === "milestone" ? "0d" : `${formatDuration({ minutes: s.duration, elapsed: false }, c.project)} (auto)`}</div>
          ) : editing === "duration" ? (
            <input
              autoFocus
              className="sg-drawer-input mono"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onFocus={(e) => e.target.select()}
              onBlur={() => commit("duration", draft.trim() || null, formatDuration(t.duration, c.project))}
              onKeyDown={(e) => (e.key === "Enter" ? e.currentTarget.blur() : e.key === "Escape" ? (e.stopPropagation(), setEditing(null)) : null)}
            />
          ) : (
            <button className="sg-drawer-value mono is-editable" onClick={() => startEdit("duration", formatDuration(t.duration, c.project))}>
              {formatDuration(t.duration, c.project)}
            </button>
          )}
        </div>
        <div className="sg-drawer-field">
          <div className="sg-drawer-label">Deadline</div>
          <div className={"sg-drawer-value mono" + (t.deadline !== undefined && s.finish > t.deadline ? " is-late-text" : "")}>{t.deadline !== undefined ? endDay(t.deadline) : "—"}</div>
        </div>
      </div>

      <section className="sg-drawer-section">
        <div className="sg-drawer-label">Assigned</div>
        {t.assign.length ? (
          <div className="sg-drawer-assigns">
            {t.assign.map((a) => (
              <span key={a.resource} className="sg-drawer-assign">
                {c.project.resources.get(a.resource)?.name ?? a.resource}
                {a.units !== 1 ? ` · ${Math.round(a.units * 100)}%` : ""}
              </span>
            ))}
          </div>
        ) : (
          <div className="sg-drawer-muted">Nobody</div>
        )}
      </section>

      <section className="sg-drawer-section sg-drawer-notes">
        <div className="sg-drawer-label">Notes</div>
        {editing === "notes" ? (
          <textarea
            autoFocus
            className="sg-drawer-textarea"
            value={draft}
            rows={3}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => commit("notes", draft.trim() || null, t.notes ?? "")}
            onKeyDown={(e) => (e.key === "Escape" ? (e.stopPropagation(), setEditing(null)) : null)}
          />
        ) : (
          <button className={"sg-drawer-value is-editable" + (t.notes ? "" : " is-muted")} onClick={() => startEdit("notes", t.notes ?? "")}>
            {t.notes || "Add notes…"}
          </button>
        )}
      </section>
    </aside>
  );
}

function DepList({ title, empty, rows, c, task, drivers, direction, onJump, onRetype, onRemove, onAdd }: {
  title: string;
  empty: string;
  rows: { id: string; dep: Dep }[];
  c: Committed;
  task: Task;
  drivers: string[];
  direction: "pred" | "succ";
  onJump: (id: string) => void;
  onRetype: (dep: Dep, type: DepType, lag: string, other: string) => void;
  onRemove: (dep: Dep, other: string) => void;
  onAdd: (id: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const self = c.schedule.tasks.get(task.id)!;
  return (
    <section className="sg-drawer-section sg-deps">
      <div className="sg-drawer-label sg-deps-head">
        <span>
          {title} <span className="sg-count">{rows.length}</span>
        </span>
        <button className="sg-chip-sm" onClick={() => setAdding((a) => !a)} aria-expanded={adding}>
          + Add
        </button>
      </div>
      {adding ? (
        <TaskPicker
          c={c}
          exclude={new Set([task.id, ...rows.map((r) => r.id)])}
          placeholder={direction === "pred" ? `What must happen before “${task.name}”?` : `What waits on “${task.name}”?`}
          onPick={(id) => (setAdding(false), onAdd(id))}
          onCancel={() => setAdding(false)}
        />
      ) : null}
      {!rows.length && !adding ? <div className="sg-drawer-muted">{empty}</div> : null}
      <ul className="sg-deps-list">
        {rows.map(({ id, dep }) => {
          const other = c.project.tasks.find((x) => x.id === id)!;
          const os = c.schedule.tasks.get(id)!;
          const pred = direction === "pred" ? os : self;
          const isMet = met(dep, pred.progress);
          const driving = direction === "pred" ? drivers.includes(id) : os.drivers.includes(task.id);
          const lag = lagText(dep, c);
          // Waiting on: when the predecessor reaches the point this link needs. Blocks: when the successor starts.
          const short = (m: number) => day(m).slice(4); // "Nov 30": rows are narrow
          const when = direction === "pred" ? (dep.type[0] === "F" ? `finishes ${short(os.finish % 1440 === 0 ? os.finish - 1 : os.finish)}` : `starts ${short(os.start)}`) : `starts ${short(os.start)}`;
          return (
            <li key={id} className={"sg-dep" + (driving ? " is-driving" : "")}>
              <span className={"sg-dep-status " + (isMet ? "is-met" : direction === "pred" ? "is-blocking" : "is-open")} title={isMet ? "Done" : direction === "pred" ? "Not done yet" : "Waiting"} />
              <div className="sg-dep-main">
                <button className="sg-dep-name" onClick={() => onJump(id)} title={RELATION[dep.type].verb(direction === "pred" ? other.name : task.name, direction === "pred" ? task.name : other.name)}>
                  {other.name}
                </button>
                <span className="sg-dep-sub">
                  {when}
                  {driving ? <b className="sg-dep-driving">{direction === "pred" ? " · driving" : " · driven by this"}</b> : null}
                </span>
              </div>
              <select
                className="sg-dep-type"
                value={dep.type}
                title={RELATION[dep.type].short}
                aria-label="Link type"
                onChange={(e) => onRetype(dep, e.target.value as DepType, lag, id)}
              >
                {LINK_TYPES.map((x) => (
                  <option key={x} value={x}>
                    {x} · {RELATION[x].short}
                  </option>
                ))}
              </select>
              <LagInput value={lag} onCommit={(v) => onRetype(dep, dep.type, v, id)} />
              <button className="sg-dep-x" onClick={() => onRemove(dep, id)} aria-label={`Remove link with ${other.name}`} title="Remove link">
                ✕
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function LagInput({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input
      className="sg-dep-lag"
      value={v}
      placeholder="+0d"
      aria-label="Lag"
      title="Lag: 2d, -1d (lead), 50%, 1ed (calendar days)"
      spellCheck={false}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v.trim() !== value && onCommit(v.trim())}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") (e.stopPropagation(), setV(value), e.currentTarget.blur());
      }}
    />
  );
}

/** Type-ahead task search: ↑↓ to move, Enter to pick, Esc to cancel. */
function TaskPicker({ c, exclude, placeholder, onPick, onCancel }: { c: Committed; exclude: Set<string>; placeholder: string; onPick: (id: string) => void; onCancel: () => void }) {
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const matches = useMemo(() => {
    const s = q.trim().toLowerCase();
    return c.project.tasks.filter((t) => !exclude.has(t.id) && (!s || t.name.toLowerCase().includes(s) || t.id.includes(s))).slice(0, 8);
  }, [q, c, exclude]);
  useEffect(() => setI(0), [q]);
  return (
    <div className="sg-picker">
      <input
        ref={input}
        autoFocus
        className="sg-drawer-input"
        value={q}
        placeholder={placeholder}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") (e.preventDefault(), setI((n) => Math.min(n + 1, matches.length - 1)));
          else if (e.key === "ArrowUp") (e.preventDefault(), setI((n) => Math.max(n - 1, 0)));
          else if (e.key === "Enter" && matches[i]) (e.preventDefault(), onPick(matches[i]!.id));
          else if (e.key === "Escape") (e.stopPropagation(), onCancel());
        }}
      />
      <ul className="sg-picker-list" role="listbox">
        {matches.map((t, k) => (
          <li key={t.id} role="option" aria-selected={k === i} className={k === i ? "is-active" : ""} onMouseEnter={() => setI(k)} onMouseDown={(e) => (e.preventDefault(), onPick(t.id))}>
            <span>{t.name}</span>
            <span className="mono">{t.id}</span>
          </li>
        ))}
        {!matches.length ? <li className="sg-drawer-muted">No matching tasks</li> : null}
      </ul>
    </div>
  );
}

