type TaskNode = { id: string; parent?: string };
type Placement = "before" | "after";

/** DOM-only drag feedback: no plan writes or React updates until drop. */
export function attachRowDrag(root: HTMLElement, options: {
  tasks: () => readonly TaskNode[];
  select: (id: string) => void;
  move: (id: string, target: string, placement: Placement) => void;
}) {
  let drag: {
    id: string; pointer: number; x: number; y: number; offsetY: number;
    left: number; width: number; height: number; active: boolean;
    source: HTMLElement; grid: HTMLElement; viewport: HTMLElement;
    parents: Map<string, string | undefined>; blocked: Set<string>;
    preview: HTMLElement | null; line: HTMLElement | null;
  } | null = null;
  let point = { x: 0, y: 0 };
  let target: { id: string; placement: Placement } | null = null;
  let frame = 0;
  const rowId = (row: Element | null) => row?.querySelector<HTMLElement>(".sg-row-actions")?.dataset.taskId;
  const end = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    const current = drag;
    drag = null;
    target = null;
    current?.preview?.remove();
    current?.line?.remove();
    current?.source.classList.remove("sg-drag-source");
    if (current && root.hasPointerCapture(current.pointer)) root.releasePointerCapture(current.pointer);
    root.classList.remove("sg-reordering");
  };
  const start = (ev: PointerEvent) => {
    if (ev.button !== 0 || !(ev.target instanceof Element) || drag) return;
    if (ev.target.closest("button, input, textarea, select, [contenteditable], .wx-toggle-icon")) return;
    const source = ev.target.closest<HTMLElement>(".wx-row");
    const id = rowId(source);
    const grid = source?.closest<HTMLElement>('[role="grid"]');
    const viewport = source?.closest<HTMLElement>(".wx-gantt");
    if (!id || !source || !grid || !viewport) return;
    const rect = source.getBoundingClientRect();
    const parents = new Map(options.tasks().map((t) => [t.id, t.parent]));
    // Index once per gesture; target checks never scan the full plan.
    const children = new Map<string, string[]>();
    for (const [child, parent] of parents) {
      if (parent) {
        const list = children.get(parent) ?? [];
        list.push(child);
        children.set(parent, list);
      }
    }
    const blocked = new Set<string>([id]);
    const queue = [id];
    while (queue.length) for (const child of children.get(queue.pop()!) ?? []) {
      if (!blocked.has(child)) { blocked.add(child); queue.push(child); }
    }
    ev.preventDefault();
    ev.stopPropagation();
    point = { x: ev.clientX, y: ev.clientY };
    drag = { id, pointer: ev.pointerId, x: ev.clientX, y: ev.clientY, offsetY: ev.clientY - rect.top,
      left: rect.left, width: rect.width, height: rect.height, source, grid, viewport,
      parents, blocked, active: false, preview: null, line: null };
  };
  const lift = () => {
    const d = drag!;
    const preview = document.createElement("div");
    preview.className = "sg-drag-preview";
    preview.setAttribute("aria-hidden", "true");
    preview.style.width = `${d.width}px`;
    preview.style.height = `${d.height}px`;
    // Copy only this row's visible cells, not a table or subtree. Measure once.
    const cells = [...d.source.children].map((cell) => {
      const rect = cell.getBoundingClientRect();
      const style = getComputedStyle(cell);
      const text = cell.querySelector<HTMLElement>(".wx-text");
      return { width: rect.width, text: cell.classList.contains("wx-col-actions") ? "" : cell.textContent ?? "",
        indent: text ? Math.max(12, text.getBoundingClientRect().left - rect.left) : 12,
        font: style.font, color: style.color, align: style.textAlign };
    });
    for (const cell of cells) {
      const el = document.createElement("div");
      el.textContent = cell.text;
      Object.assign(el.style, { width: `${cell.width}px`, paddingLeft: `${cell.indent}px`, font: cell.font, color: cell.color, textAlign: cell.align });
      preview.append(el);
    }
    const line = document.createElement("div");
    line.className = "sg-row-drop-line";
    line.setAttribute("aria-hidden", "true");
    line.hidden = true;
    root.append(preview, line);
    d.preview = preview;
    d.line = line;
    d.source.classList.add("sg-drag-source");
    root.classList.add("sg-reordering");
    root.setPointerCapture(d.pointer);
    d.active = true;
  };
  const isDescendant = (id: string, ancestor: string) => {
    for (let parent = drag!.parents.get(id); parent; parent = drag!.parents.get(parent)) {
      if (parent === ancestor) return true;
    }
    return false;
  };
  const paint = () => {
    frame = 0;
    const d = drag;
    if (!d?.active) return;
    const view = d.viewport.getBoundingClientRect();
    const grid = d.grid.getBoundingClientRect();
    const inside = point.x >= grid.left && point.x <= Math.min(grid.right, window.innerWidth);
    const speed = inside && point.y >= view.top && point.y <= view.bottom
      ? point.y < view.top + 88 ? -10 : point.y > view.bottom - 36 ? 10 : 0 : 0;
    const oldScroll = d.viewport.scrollTop;
    if (speed) d.viewport.scrollTop += speed;
    // Hit test once per animation frame. Neither overlay intercepts the pointer.
    const row = document.elementFromPoint(point.x, point.y)?.closest<HTMLElement>(".wx-row") ?? null;
    const id = rowId(row);
    let lineY: number | null = null;
    target = null;
    if (row && d.grid.contains(row) && id && !d.blocked.has(id)) {
      const rect = row.getBoundingClientRect();
      const placement = point.y < rect.top + rect.height / 2 ? "before" : "after";
      let bottom = rect.bottom;
      // "After summary" means after its entire subtree, just like the editor.
      if (placement === "after") {
        let sibling = row.nextElementSibling;
        while (sibling) {
          const child = rowId(sibling);
          if (!child || !isDescendant(child, id)) break;
          bottom = sibling.getBoundingClientRect().bottom;
          sibling = sibling.nextElementSibling;
        }
      }
      lineY = placement === "before" ? rect.top : bottom;
      target = { id, placement };
    }
    // Writes follow reads. Transforms avoid relaying out the table while moving.
    const y = Math.max(0, Math.min(point.y - d.offsetY, window.innerHeight - d.height));
    d.preview!.style.transform = `translate3d(${d.left}px, ${y}px, 0)`;
    d.line!.hidden = lineY === null || lineY < Math.max(grid.top, view.top + 60) || lineY > view.bottom;
    // Never commit a destination whose insertion boundary is off screen.
    if (d.line!.hidden) target = null;
    if (!d.line!.hidden) {
      d.line!.style.width = `${Math.min(grid.right, window.innerWidth) - grid.left}px`;
      d.line!.style.transform = `translate3d(${grid.left}px, ${lineY! - 1}px, 0)`;
    }
    if (d.viewport.scrollTop !== oldScroll) frame = requestAnimationFrame(paint);
  };
  const move = (ev: PointerEvent) => {
    if (!drag || ev.pointerId !== drag.pointer) return;
    point = { x: ev.clientX, y: ev.clientY };
    if (!drag.active) {
      if (Math.hypot(point.x - drag.x, point.y - drag.y) < 5) return;
      lift();
    }
    ev.preventDefault();
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const drop = (ev: PointerEvent) => {
    if (!drag || ev.pointerId !== drag.pointer) return;
    const { id, active } = drag;
    // Flush the last pointer position even if release beats the pending frame.
    if (active) {
      point = { x: ev.clientX, y: ev.clientY };
      cancelAnimationFrame(frame);
      paint();
    }
    const destination = target;
    end();
    if (!active) options.select(id);
    else if (destination) options.move(id, destination.id, destination.placement);
  };
  const cancel = (ev: KeyboardEvent) => {
    if (drag && ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); end(); }
  };
  root.addEventListener("pointerdown", start, true);
  window.addEventListener("pointermove", move, { passive: false });
  window.addEventListener("pointerup", drop);
  window.addEventListener("pointercancel", end);
  window.addEventListener("blur", end);
  window.addEventListener("keydown", cancel, true);
  root.addEventListener("lostpointercapture", end);
  return () => {
    end();
    root.removeEventListener("pointerdown", start, true);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", drop);
    window.removeEventListener("pointercancel", end);
    window.removeEventListener("blur", end);
    window.removeEventListener("keydown", cancel, true);
    root.removeEventListener("lostpointercapture", end);
  };
}
