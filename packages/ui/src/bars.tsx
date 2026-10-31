import { createPortal } from "react-dom";
import type { IApi, ITask } from "@svar-ui/react-gantt";
import { dayIndex } from "./rows";

// Pixels per day, averaged across visible bars for stability at month/quarter zoom.
// Individual bars measure work spans; averaging smooths month-length variance for ghost/slack placement.
let pxPerDay = 32;
let pxSamples: number[] = [];
export const measurePxPerDay = (t: ITask): number | null => {
  const days = dayIndex(t.end!) - dayIndex(t.start!);
  if (!(days > 0 && t.$w)) return null;
  const v = t.$w / days;
  if (pxSamples.length < 6) pxSamples.push(v); else { pxSamples.shift(); pxSamples.push(v); }
  pxPerDay = pxSamples.reduce((a,b)=>a+b,0)/pxSamples.length;
  return v;
};
// Reset sampler when the project changes (called from App tick increment via reinterpretation of pxSamples pruning)
export const resetPxSampler = () => { pxSamples = []; pxPerDay = 32; };

/** Bar content drawn on top of SVAR's (transparent) bar, which stays the hit area for drag/resize/links. */
export function TaskBar({ data }: { data: ITask }) {
  const own = data.type === "milestone" ? null : measurePxPerDay(data);
  if (own) pxPerDay = own;
  const px = own ?? pxPerDay;
  const startIdx = dayIndex(data.start!);
  const ghost =
    data.ghostStart && data.type !== "summary" ? (
      <div
        className={"sg-ghost" + (data.type === "milestone" ? " is-milestone" : "")}
        style={{
          left: (dayIndex(data.ghostStart) - startIdx) * px,
          width: Math.max((dayIndex(data.ghostEnd) - dayIndex(data.ghostStart)) * px, 0),
        }}
      />
    ) : null;

  if (data.type === "milestone")
    return <>{ghost}<span className={"sg-label is-ms" + (data.isCritical ? " is-critical" : "")}>{data.text}</span></>;
  if (data.type === "summary") return <div className="sg-summary" />;

  const inside = (data.$w ?? 0) >= (data.text ?? "").length * 6.4 + 22;
  const progressStriped = (data.progress ?? 0) > 0 && (data.progress ?? 0) < 100;
  return (
    <>
      {ghost}
      <div
        className={
          "sg-fill" +
          (data.isCritical ? " is-critical" : "") +
          (data.newCritical ? " is-new-critical" : "") +
          (data.late ? " is-late" : "") +
          (progressStriped ? " has-progress" : "")
        }
      >
        <div className="sg-progress" style={{ width: `${data.progress ?? 0}%` }} />
        {inside ? <span className="sg-in">{data.text}</span> : null}
      </div>
      {data.lateEnd && data.lateEnd > data.end! ? <div className="sg-slack" style={{ width: (dayIndex(data.lateEnd) - dayIndex(data.end!)) * px }} /> : null}
      {inside ? null : <span className="sg-label">{data.text}</span>}
    </>
  );
}

/** Today marker, portalled into SVAR's bar layer so it scrolls with the chart.
 *  Prefers SVAR's own scale geometry (accurate at month/quarter); falls back to px-per-day averaging.
 */
export function TodayLine({ api, host, tick }: { api: IApi | null; host: HTMLElement | null; tick: number }) {
  if (!host || !api) return null;
  void tick;
  const st = api.getState() as unknown as { _scales?: { diff: (a: Date,b: Date,u: string)=>number; start: Date; lengthUnit: string; }; _start?: Date; cellWidth?: number; _tasks?: ITask[]; selected?: unknown[] };
  const now = new Date();
  let x: number | null = null;
  // Prefer scale geometry when available (authoritative px)
  if (st._scales && st._start && st.cellWidth) {
    try {
      const { diff, lengthUnit } = st._scales as { diff: (a: Date,b: Date,u: string)=>number; lengthUnit: string };
      // diff is in lengthUnit units; multiply by cellWidth for px. Verify ordering: diff(now, _start)
      const units = diff(now, st._start, lengthUnit);
      x = units * st.cellWidth;
    } catch {}
  }
  if (x === null || !Number.isFinite(x)) {
    const ref = (st._tasks ?? api.getState()._tasks).find((t) => typeof t.$x === "number" && measurePxPerDay(t));
    if (!ref) return null;
    x = ref.$x + (dayIndex(now) - dayIndex(ref.start!)) * (measurePxPerDay(ref) ?? pxPerDay);
  }
  // Don't render wildly off-screen today (+/- 6 months)
  if (x === null || !Number.isFinite(x) || x < -5000 || x > 50000) return null;
  return createPortal(
    <div className="sg-today" style={{ left: x! }}>
      <span>Today</span>
    </div>,
    host,
  );
}

const editableUnlessSummary = (row?: { type?: string }) => (row?.type === "summary" ? null : "text");

export const columns = [
  { id: "text", header: "Task", flexgrow: 1, editor: "text" },
  { id: "startLabel", header: "Start", width: 66, align: "right" as const },
  { id: "dur", header: "Dur", width: 54, align: "right" as const, editor: editableUnlessSummary },
  { id: "progress", header: "%", width: 52, align: "right" as const, editor: editableUnlessSummary, template: (v: number) => (v ? `${v}%` : "") },
  { id: "after", header: "After", width: 124, editor: "text" },
];
