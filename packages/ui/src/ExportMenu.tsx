import { useEffect, useRef } from "react";
import { EXPORT_FORMATS, type ExportFormat } from "@simplegantt/core";

/** Download an export from the local server; resolves to the exporter's warnings. */
export async function downloadExport(format: ExportFormat): Promise<string[]> {
  const res = await fetch(`/api/export?format=${format}`);
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `export failed (HTTP ${res.status})`);
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? `plan.${format}`;
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return JSON.parse(decodeURIComponent(res.headers.get("x-sgantt-warnings") ?? "%5B%5D")) as string[];
}

export function ExportMenu({ open, onClose, onExport, onImport }: { open: boolean; onClose: () => void; onExport: (f: ExportFormat) => void; onImport: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && !(e.target as Element).closest?.(".sg-export-btn") && close.current();
    const key = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), close.current());
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [open]);
  if (!open) return null;
  return (
    <div ref={ref} className="sg-menu" role="menu" aria-label="Export and import">
      <div className="sg-menu-head">Export to…</div>
      {EXPORT_FORMATS.map((f) => (
        <button key={f.id} role="menuitem" className="sg-menu-item" onClick={() => (onClose(), onExport(f.id))}>
          <span className="sg-menu-title">
            {f.label} <span className="sg-menu-ext">.{f.ext}</span>
          </span>
          <span className="sg-menu-apps">{f.apps}</span>
        </button>
      ))}
      <div className="sg-menu-sep" />
      <button role="menuitem" className="sg-menu-item" onClick={() => (onClose(), onImport())}>
        <span className="sg-menu-title">Import a file…</span>
        <span className="sg-menu-apps">MS Project .xml · CSV/Excel from Jira, Asana, Wrike, TeamGantt, Smartsheet, MS Project. Or drop a file anywhere.</span>
      </button>
    </div>
  );
}
