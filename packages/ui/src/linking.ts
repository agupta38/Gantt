import { useEffect, useRef } from "react";
import type { DepType } from "@simplegantt/core";
import { fromDomId, RELATION } from "./deps";

type Side = "start" | "finish";

export interface LinkHandlers {
  /** Create (or retype) a link: `to` waits on `from`. */
  onCreate: (from: string, to: string, type: DepType) => void;
  /** An existing arrow was clicked. */
  onOpen: (from: string, to: string, x: number, y: number) => void;
  nameOf: (id: string) => string;
}

const typeOf = (from: Side, to: Side): DepType => `${from === "finish" ? "F" : "S"}${to === "start" ? "S" : "F"}` as DepType;

/**
 * Drag from a bar's start/finish handle to another bar to link them (SVAR's free build only supports
 * click-then-click, which still works). Dropping on the bar body links to its start; dropping on a handle
 * links to that end. Clicking an arrow opens the link editor instead of SVAR's (icon-less) delete button.
 */
export function useLinkInteractions(root: HTMLElement | null, handlers: LinkHandlers) {
  const h = useRef(handlers);
  h.current = handlers;

  useEffect(() => {
    if (!root) return;
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "sg-link-preview");
    const line = document.createElementNS(NS, "path");
    svg.appendChild(line);
    const label = document.createElement("div");
    label.className = "sg-link-label";
    root.append(svg, label);

    let drag: { from: string; side: Side; x0: number; y0: number; moved: boolean; target: { id: string; side: Side; el: Element } | null } | null = null;
    let swallowClick = false;

    const clearTarget = () => drag?.target?.el.classList.remove("sg-link-target");
    const reset = () => {
      clearTarget();
      drag = null;
      root.classList.remove("sg-linking");
      svg.style.display = label.style.display = "none";
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const handle = (e.target as Element | null)?.closest?.(".wx-link");
      const bar = handle?.closest(".wx-bar[data-id]");
      if (!handle || !bar || !root.contains(bar)) return;
      e.stopPropagation();
      const r = handle.getBoundingClientRect();
      drag = { from: fromDomId(bar.getAttribute("data-id")!), side: handle.classList.contains("wx-left") ? "start" : "finish", x0: r.left + r.width / 2, y0: r.top + r.height / 2, moved: false, target: null };
    };
    // SVAR starts bar dragging on mousedown; keep it off the handles.
    const onMouseDown = (e: MouseEvent) => {
      const handle = (e.target as Element | null)?.closest?.(".wx-link");
      if (handle && root.contains(handle)) e.stopPropagation();
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!drag) return;
      if (!drag.moved) {
        if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 5) return;
        drag.moved = true;
        root.classList.add("sg-linking");
        svg.style.display = label.style.display = "block";
      }
      e.preventDefault();
      const under = document.elementFromPoint(e.clientX, e.clientY);
      const bar = under?.closest(".wx-bar[data-id]");
      const raw = bar?.getAttribute("data-id");
      const id = raw ? fromDomId(raw) : undefined;
      let target: typeof drag.target = null;
      if (bar && id && id !== drag.from && root.contains(bar)) {
        const handle = under?.closest(".wx-link");
        target = { id, side: handle ? (handle.classList.contains("wx-left") ? "start" : "finish") : "start", el: bar };
      }
      if (target?.el !== drag.target?.el) {
        clearTarget();
        target?.el.classList.add("sg-link-target");
      }
      drag.target = target;

      // Elbow from the handle to the pointer, like the arrows themselves.
      const dx = drag.side === "finish" ? 14 : -14;
      line.setAttribute("d", `M${drag.x0},${drag.y0} h${dx} V${e.clientY} H${e.clientX}`);
      const from = h.current.nameOf(drag.from);
      label.textContent = target ? `${from} → ${h.current.nameOf(target.id)} · ${RELATION[typeOf(drag.side, target.side)].short}` : `${from}: drop on a task to link`;
      label.classList.toggle("is-ready", !!target);
      // Beside the pointer, flipped to the other side near the window edges.
      const w = label.offsetWidth;
      const lx = e.clientX + 14 + w > innerWidth - 8 ? e.clientX - 14 - w : e.clientX + 14;
      const ly = e.clientY + 40 > innerHeight ? e.clientY - 34 : e.clientY + 14;
      label.style.transform = `translate(${Math.max(8, lx)}px, ${ly}px)`;
    };

    const onPointerUp = () => {
      if (!drag) return;
      const d = drag;
      reset();
      if (!d.moved) return; // a plain click: SVAR's click-then-click linking takes over
      swallowClick = true;
      setTimeout(() => (swallowClick = false), 0);
      if (d.target) h.current.onCreate(d.from, d.target.id, typeOf(d.side, d.target.side));
    };

    const onClick = (e: MouseEvent) => {
      if (swallowClick) {
        swallowClick = false;
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      const g = (e.target as Element | null)?.closest?.(".wx-line[data-link-id]");
      if (!g || !root.contains(g)) return;
      const [from, to] = fromDomId(g.getAttribute("data-link-id")!).split(">");
      if (!from || !to) return;
      e.stopPropagation();
      e.preventDefault();
      h.current.onOpen(from, to, e.clientX, e.clientY);
    };

    const onKey = (e: KeyboardEvent) => {
      if (drag?.moved && e.key === "Escape") {
        e.stopPropagation();
        reset();
      }
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("click", onClick, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      reset();
      svg.remove();
      label.remove();
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [root]);
}
