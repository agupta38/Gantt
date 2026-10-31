import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Committed, DepType } from "@simplegantt/core";
import { LINK_TYPES, lagPhrase, lagText, RELATION } from "./deps";

export interface LinkRef {
  from: string;
  to: string;
  x: number;
  y: number;
}

/** Edit one arrow: type, lag, or delete. Keys: 1–4 type, L lag, ⌫ delete, Esc close. */
export function LinkPopover({ c, link, onClose, onChange, onDelete, onSelect }: {
  c: Committed;
  link: LinkRef;
  onClose: () => void;
  onChange: (type: DepType, lag: string) => void;
  onDelete: () => void;
  onSelect: (id: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const lagRef = useRef<HTMLInputElement>(null);
  const succ = c.project.tasks.find((t) => t.id === link.to);
  const pred = c.project.tasks.find((t) => t.id === link.from);
  const dep = succ?.after.find((d) => d.from === link.from);
  const [lag, setLag] = useState(dep ? lagText(dep, c) : "");
  const [pos, setPos] = useState({ left: link.x, top: link.y });

  useEffect(() => setLag(dep ? lagText(dep, c) : ""), [dep, c]);
  // Keep the popover on screen.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.max(8, Math.min(link.x + 8, innerWidth - r.width - 8)), top: Math.max(8, Math.min(link.y + 8, innerHeight - r.height - 8)) });
  }, [link.x, link.y]);

  // One stable listener reading the latest values: re-subscribing on every render would drop keys whose
  // handling re-renders the app mid-dispatch (listeners removed during dispatch are skipped).
  const latest = useRef({ dep, lag, onChange, onClose, onDelete });
  latest.current = { dep, lag, onChange, onClose, onDelete };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { dep, lag, onChange, onClose, onDelete } = latest.current;
      const typing = (e.target as HTMLElement).tagName === "INPUT";
      if (e.key === "Escape") return void (e.preventDefault(), e.stopPropagation(), onClose());
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key >= "1" && e.key <= "4" && dep) return void (e.preventDefault(), e.stopPropagation(), onChange(LINK_TYPES[Number(e.key) - 1]!, lag));
      if ((e.key === "Backspace" || e.key === "Delete") && dep) return void (e.preventDefault(), e.stopPropagation(), onDelete());
      if (e.key.toLowerCase() === "l") return void (e.preventDefault(), e.stopPropagation(), lagRef.current?.focus());
    };
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) latest.current.onClose();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, []);

  if (!succ || !pred || !dep) return null;
  const s = c.schedule.tasks.get(succ.id)!;
  const driving = s.drivers.includes(pred.id);
  const perDay = c.project.hoursPerDay * 60;
  const freeDays = Math.round((Math.max(0, c.schedule.tasks.get(pred.id)!.freeSlack) / perDay) * 10) / 10;

  return (
    <div ref={ref} className="sg-linkpop" role="dialog" aria-label="Edit dependency" style={pos}>
      <div className="sg-linkpop-names">
        <button onClick={() => onSelect(pred.id)}>{pred.name}</button>
        <span className="sg-linkpop-arrow">→</span>
        <button onClick={() => onSelect(succ.id)}>{succ.name}</button>
      </div>
      <div className="sg-linkpop-sentence">
        {RELATION[dep.type].verb(pred.name, succ.name)}
        {lagPhrase(dep, c)}.
      </div>
      <div className="sg-linkpop-meta">
        {driving ? <span className="sg-badge is-driving">Driving: sets {succ.name}'s date</span> : <span className="sg-badge">Not driving{freeDays > 0 ? ` · ${freeDays}d of slack` : ""}</span>}
      </div>
      <div className="sg-seg sg-linkpop-types" role="group" aria-label="Link type">
        {LINK_TYPES.map((t, i) => (
          <button key={t} aria-pressed={dep.type === t} title={`${RELATION[t].short} (${i + 1})`} onClick={() => onChange(t, lag)}>
            {t}
          </button>
        ))}
      </div>
      <form
        className="sg-linkpop-lag"
        onSubmit={(e) => {
          e.preventDefault();
          onChange(dep.type, lag.trim());
        }}
      >
        <label>
          Lag <kbd>L</kbd>
          <input ref={lagRef} value={lag} placeholder="0d" onChange={(e) => setLag(e.target.value)} spellCheck={false} aria-label="Lag, e.g. 2d, -1d, 50%, 1ed" />
        </label>
        <span className="sg-linkpop-hint">2d · -1d lead · 50% · 3ed calendar</span>
      </form>
      <div className="sg-linkpop-foot">
        <button className="sg-btn danger" onClick={onDelete}>
          Remove link <kbd>⌫</kbd>
        </button>
        <span className="sg-linkpop-keys">
          <kbd>1</kbd>–<kbd>4</kbd> type · <kbd>Esc</kbd>
        </span>
      </div>
    </div>
  );
}
