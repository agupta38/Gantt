import { createPortal } from "react-dom";
import type { IApi, ITask } from "@svar-ui/react-gantt";
import { dayIndex } from "./rows";

// Pixels per day at the current zoom. Each bar measures its own; milestones use the last measured value.
// (Linear in days, so a few px off at month/quarter zoom.)
let pxPerDay = 32;
export const measurePxPerDay = (t: ITask) => {
  const days = dayIndex(t.end!) - dayIndex(t.start!);
  return days > 0 && t.$w ? t.$w / days : null;
};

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
  return (
    <>
      {ghost}
      <div className={"sg-fill" + (data.isCritical ? " is-critical" : "") + (data.newCritical ? " is-new-critical" : "") + (data.late ? " is-late" : "")}>
        <div className="sg-progress" style={{ width: `${data.progress ?? 0}%` }} />
        {inside ? <span className="sg-in">{data.text}</span> : null}
      </div>
      {data.lateEnd && data.lateEnd > data.end! ? <div className="sg-slack" style={{ width: (dayIndex(data.lateEnd) - dayIndex(data.end!)) * px }} /> : null}
      {inside ? null : <span className="sg-label">{data.text}</span>}
    </>
  );
}

/** Today marker, portalled into SVAR's bar layer so it scrolls with the chart. */
export function TodayLine({ api, host, tick }: { api: IApi | null; host: HTMLElement | null; tick: number }) {
  if (!host || !api) return null;
  void tick;
  const ref = api.getState()._tasks.find((t) => typeof t.$x === "number" && measurePxPerDay(t));
  if (!ref) return null;
  const now = new Date();
  const x = ref.$x + (dayIndex(now) - dayIndex(ref.start!)) * measurePxPerDay(ref)!;
  return createPortal(
    <div className="sg-today" style={{ left: x }}>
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
