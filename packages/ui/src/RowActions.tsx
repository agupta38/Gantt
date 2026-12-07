/** Small, dependency-free controls; the grid owns selection and virtualization. */

export function RowActions({ row }: { row: { id: string | number; text?: string } }) {
  const id = String(row.id);
  return (
    <div className="sg-row-actions" data-task-id={id} onPointerDown={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className="sg-row-add"
        aria-label={`Add task after ${row.text ?? "task"}`}
        title="Add a task below at the same level"
        onClick={(e) => e.currentTarget.dispatchEvent(new CustomEvent("sg-add-task", { bubbles: true, detail: id }))}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
      </button>
    </div>
  );
}
