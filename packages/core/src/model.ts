import type { Calendar } from "./calendar";
import type { Minute } from "./time";

export type DepType = "FS" | "SS" | "FF" | "SF";

export type Lag =
  | { kind: "work"; minutes: number } // working time, e.g. +2d
  | { kind: "elapsed"; minutes: number } // calendar time, e.g. +2ed
  | { kind: "percent"; value: number }; // of the predecessor's duration, e.g. +50%

export interface Dep {
  from: string;
  type: DepType;
  lag: Lag;
}

export type ConstraintType = "ASAP" | "ALAP" | "SNET" | "SNLT" | "FNET" | "FNLT" | "MSO" | "MFO";

export interface Constraint {
  type: ConstraintType;
  date?: Minute;
}

export interface Duration {
  minutes: number;
  /** Elapsed durations run around the clock, ignoring the calendar (MS Project's "ed"). */
  elapsed: boolean;
}

export interface Assignment {
  resource: string;
  units: number; // 1 = 100%
}

export interface Task {
  id: string;
  name: string;
  parent?: string;
  /** Derived: "summary" when other tasks name this one as parent. */
  kind: "task" | "milestone" | "summary";
  duration: Duration;
  after: Dep[];
  constraint: Constraint;
  deadline?: Minute;
  /** Manually scheduled: dates are pinned and the engine never moves them. */
  manual?: { start: Minute; finish: Minute };
  progress: number; // 0–100
  assign: Assignment[];
  calendar?: string;
  notes?: string;
}

export interface Resource {
  id: string;
  name: string;
  maxUnits: number;
  /** Days off, as day numbers. */
  off: ReadonlySet<number>;
}

export interface Project {
  name: string;
  start: Minute;
  calendar: string;
  hoursPerDay: number;
  daysPerWeek: number;
  calendars: ReadonlyMap<string, Calendar>;
  resources: ReadonlyMap<string, Resource>;
  /** In file order, which is display order. */
  tasks: Task[];
}
