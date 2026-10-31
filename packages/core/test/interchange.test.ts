import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { exportPlan, formatDate, importPlan, parseCsv, readXlsx, validateText, type Committed } from "../src";

const example = validateText(readFileSync(join(import.meta.dir, "fixtures/website-relaunch.gantt.yaml"), "utf8"));

/** Same dates for every task, matched by name. */
function sameSchedule(a: Committed, b: Committed) {
  const byName = new Map(b.project.tasks.map((t) => [t.name, t.id]));
  const diffs: string[] = [];
  for (const t of a.project.tasks) {
    const x = a.schedule.tasks.get(t.id)!;
    const id = byName.get(t.name);
    const y = id && b.schedule.tasks.get(id);
    if (!y) diffs.push(`${t.name}: missing`);
    else if (formatDate(x.start) !== formatDate(y.start) || formatDate(x.finish) !== formatDate(y.finish))
      diffs.push(`${t.name}: ${formatDate(x.start)}→${formatDate(x.finish)} became ${formatDate(y.start)}→${formatDate(y.finish)}`);
  }
  expect(diffs).toEqual([]);
}

// propOrder lists from MPXJ's schema bindings (generated from Microsoft's mspdi.xsd).
const ORDER: Record<string, string[]> = JSON.parse(readFileSync(join(import.meta.dir, "fixtures/mspdi-order.json"), "utf8"));
const CONTAINERS = new Set(["Calendars", "WeekDays", "WorkingTimes", "Exceptions", "Tasks", "Resources", "Assignments"]);

/** Elements that appear out of schema order, or aren't allowed where they are. */
function orderProblems(xml: string): string[] {
  const problems: string[] = [];
  const stack: { name: string; last: number }[] = [];
  for (const m of xml.matchAll(/<(\/?)([A-Za-z]\w*)[^>]*?(\/?)>(?:([^<]*)<\/\2>)?/g)) {
    const [, closing, name, selfClosing, leaf] = m;
    if (closing) {
      stack.pop();
      continue;
    }
    const parent = stack.at(-1);
    const list = parent && !CONTAINERS.has(parent.name) ? ORDER[parent.name] : undefined;
    if (parent && list) {
      const i = list.indexOf(name!.toLowerCase());
      if (i < 0) problems.push(`<${name}> is not allowed in <${parent.name}>`);
      else if (i < parent.last) problems.push(`<${name}> comes after <${list[parent.last]}> in <${parent.name}>`);
      else parent.last = i;
    }
    if (!selfClosing && leaf === undefined) stack.push({ name: name!, last: -1 });
  }
  return problems;
}

const text = (d: string | Uint8Array) => (typeof d === "string" ? d : new TextDecoder().decode(d));

describe("Microsoft Project XML", () => {
  const xml = text(exportPlan(example, "mspdi").data);

  test("round-trips the example with identical dates, links and hierarchy", () => {
    const back = importPlan("plan.xml", xml);
    sameSchedule(example, back.committed);
    const t = (id: string) => back.committed.project.tasks.find((x) => x.name === example.project.tasks.find((y) => y.id === id)!.name)!;
    expect(t("design-system").after[0]).toMatchObject({ type: "SS", lag: { kind: "work", minutes: 2 * 480 } });
    expect(t("uat").parent).toBe(t("launch").id);
    expect(back.committed.project.resources.size).toBe(4);
    expect(back.warnings).toEqual([]);
  });

  test("writes what MS Project expects", () => {
    expect(xml).toStartWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Project xmlns="http://schemas.microsoft.com/project">');
    expect(xml).toContain("<UID>0</UID>"); // project summary task
    expect(xml).toMatch(/<Duration>PT\d+H\d+M0S<\/Duration>/); // hours-only xsd:duration
    expect(xml).toContain("<Type>3</Type>"); // an SS link
    expect(xml).toContain("<LinkLag>9600</LinkLag>"); // 2d in tenths of a minute
    expect(xml).toContain("<ConstraintType>4</ConstraintType>"); // SNET
    expect(xml).toContain("<FromDate>2026-12-24T00:00:00</FromDate>"); // year-end holiday
    expect(xml).not.toMatch(/<(\w+)>undefined<\/\1>/);
  });

  test("child elements follow the MSPDI schema order (MS Project rejects out-of-order XML)", () => {
    expect(orderProblems(xml)).toEqual([]);
    // The checker itself catches violations:
    expect(orderProblems(xml.replace("<Name>Website relaunch.xml</Name>\n\t<Title>Website relaunch</Title>", "<Title>Website relaunch</Title>\n\t<Name>Website relaunch.xml</Name>"))).toEqual([
      "<Name> comes after <title> in <Project>",
    ]);
    expect(orderProblems(xml.replace("<Priority>500</Priority>", "<Bogus>1</Bogus>"))[0]).toBe("<Bogus> is not allowed in <Task>");
  });

  test("imports files shaped like MS Project's own output", () => {
    const fixture = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Project xmlns="http://schemas.microsoft.com/project">
  <Name>launch.xml</Name><Title>Launch</Title><StartDate>2026-11-02T08:00:00</StartDate><CalendarUID>1</CalendarUID><MinutesPerDay>480</MinutesPerDay>
  <Calendars><Calendar><UID>1</UID><Name>Standard</Name><IsBaseCalendar>1</IsBaseCalendar><BaseCalendarUID>-1</BaseCalendarUID>
    <WeekDays>
      <WeekDay><DayType>1</DayType><DayWorking>0</DayWorking></WeekDay>
      <WeekDay><DayType>2</DayType><DayWorking>1</DayWorking><WorkingTimes><WorkingTime><FromTime>08:00:00</FromTime><ToTime>12:00:00</ToTime></WorkingTime><WorkingTime><FromTime>13:00:00</FromTime><ToTime>17:00:00</ToTime></WorkingTime></WorkingTimes></WeekDay>
      <WeekDay><DayType>0</DayType><DayWorking>0</DayWorking><TimePeriod><FromDate>2026-11-11T00:00:00</FromDate><ToDate>2026-11-11T23:59:00</ToDate></TimePeriod></WeekDay>
    </WeekDays>
    <Exceptions><Exception><EnteredByOccurrences>0</EnteredByOccurrences><TimePeriod><FromDate>2026-11-11T00:00:00</FromDate><ToDate>2026-11-11T23:59:00</ToDate></TimePeriod><Occurrences>1</Occurrences><Name>Holiday</Name><Type>1</Type><DayWorking>0</DayWorking></Exception></Exceptions>
  </Calendar></Calendars>
  <Tasks>
    <Task><UID>0</UID><ID>0</ID><Name>Launch</Name><OutlineLevel>0</OutlineLevel><Summary>1</Summary></Task>
    <Task><UID>1</UID><ID>1</ID><Name>Build</Name><Manual>0</Manual><OutlineLevel>1</OutlineLevel><Summary>1</Summary><Start>2026-11-02T08:00:00</Start><Finish>2026-11-06T17:00:00</Finish><Duration>PT40H0M0S</Duration></Task>
    <Task><UID>2</UID><ID>2</ID><Name>Code</Name><Manual>0</Manual><OutlineLevel>2</OutlineLevel><Start>2026-11-02T08:00:00</Start><Finish>2026-11-04T17:00:00</Finish><Duration>PT24H0M0S</Duration><DurationFormat>53</DurationFormat><PercentComplete>40</PercentComplete></Task>
    <Task><UID>3</UID><ID>3</ID><Name>Cure</Name><Manual>0</Manual><OutlineLevel>2</OutlineLevel><Duration>PT48H0M0S</Duration><DurationFormat>8</DurationFormat>
      <PredecessorLink><PredecessorUID>2</PredecessorUID><Type>3</Type><LinkLag>50</LinkLag><LagFormat>19</LagFormat></PredecessorLink></Task>
    <Task><UID>4</UID><ID>4</ID><Name>Review</Name><Manual>0</Manual><OutlineLevel>1</OutlineLevel><Duration>PT4H0M0S</Duration><DurationFormat>5</DurationFormat><ConstraintType>4</ConstraintType><ConstraintDate>2026-11-16T08:00:00</ConstraintDate><Deadline>2026-11-20T17:00:00</Deadline>
      <PredecessorLink><PredecessorUID>1</PredecessorUID><Type>1</Type><LinkLag>24000</LinkLag><LagFormat>9</LagFormat></PredecessorLink><PredecessorLink><PredecessorUID>99</PredecessorUID><Type>1</Type><CrossProject>1</CrossProject></PredecessorLink></Task>
    <Task><UID>5</UID><ID>5</ID><Name>Press day</Name><Manual>1</Manual><OutlineLevel>1</OutlineLevel><Start>2026-12-01T08:00:00</Start><Finish>2026-12-01T17:00:00</Finish><Duration>PT8H0M0S</Duration></Task>
    <Task><UID>6</UID><ID>6</ID><Name>Done</Name><Manual>0</Manual><OutlineLevel>1</OutlineLevel><Milestone>1</Milestone><Duration>PT0H0M0S</Duration><PredecessorLink><PredecessorUID>4</PredecessorUID><Type>1</Type></PredecessorLink></Task>
  </Tasks>
  <Resources><Resource><UID>0</UID><ID>0</ID><IsNull>0</IsNull><Type>1</Type></Resource><Resource><UID>1</UID><ID>1</ID><Name>Ada Lovelace</Name><Type>1</Type><MaxUnits>0.50</MaxUnits></Resource><Resource><UID>2</UID><ID>2</ID><Name>Concrete</Name><Type>0</Type></Resource></Resources>
  <Assignments><Assignment><UID>1</UID><TaskUID>2</TaskUID><ResourceUID>1</ResourceUID><Units>0.50</Units></Assignment><Assignment><UID>2</UID><TaskUID>3</TaskUID><ResourceUID>-65535</ResourceUID></Assignment></Assignments>
</Project>`;
    const r = importPlan("launch.xml", fixture);
    const c = r.committed;
    const t = (name: string) => c.project.tasks.find((x) => x.name === name)!;
    expect(c.project.name).toBe("Launch");
    expect(c.project.tasks.map((x) => x.name)).toEqual(["Build", "Code", "Cure", "Review", "Press day", "Done"]);
    expect(t("Code").parent).toBe(t("Build").id);
    expect(t("Code").duration).toEqual({ minutes: 3 * 480, elapsed: false }); // "3 days?" (estimated)
    expect(t("Cure").duration).toEqual({ minutes: 2 * 1440, elapsed: true }); // 2 elapsed days
    expect(t("Cure").after[0]).toMatchObject({ type: "SS", lag: { kind: "percent", value: 50 } });
    expect(t("Review").after[0]).toMatchObject({ type: "FS", lag: { kind: "work", minutes: 5 * 480 } }); // 1 week
    expect(t("Review").constraint.type).toBe("SNET");
    expect(t("Review").deadline).toBeDefined();
    expect(t("Press day").manual).toBeDefined();
    expect(t("Done").kind).toBe("milestone");
    expect(t("Code").assign).toEqual([{ resource: "ada-lovelace", units: 0.5 }]);
    expect(c.project.resources.get("ada-lovelace")!.maxUnits).toBe(0.5);
    // Nov 11 is a holiday (written in both exception formats, deduped).
    expect(r.text).toContain("holidays: [ 2026-11-11 ]");
    expect(r.warnings.join("\n")).toContain("material resource");
    expect(r.warnings.join("\n")).toContain("1 link to other projects");
  });

  test("explains .mpp files", () => {
    expect(() => importPlan("plan.mpp", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))).toThrow(/Save As › XML/);
  });
});

describe("spreadsheets", () => {
  test("generic CSV round-trips ids, links and dates when imported into the plan (which keeps its calendar)", () => {
    const r = exportPlan(example, "csv");
    const csv = text(r.data);
    expect(csv.split("\r\n")[0]).toBe("\uFEFFRow,ID,WBS,Name,Type,Parent,Start,Finish,Duration,Predecessors,Depends On,Percent Complete,Resources,Constraint,Deadline,Notes");
    expect(r.warnings.join()).toContain("holidays and working hours aren't part of a spreadsheet");
    const back = importPlan("plan.csv", csv, { name: example.project.name, base: example });
    expect(back.committed.project.tasks.map((t) => t.id)).toEqual(example.project.tasks.map((t) => t.id));
    sameSchedule(example, back.committed);
  });

  test("Excel round-trips with real date cells", () => {
    const x = exportPlan(example, "xlsx");
    const sheet = readXlsx(x.data as Uint8Array);
    expect(sheet.header[3]).toBe("Name");
    expect(sheet.rows[0]![6]).toBeInstanceOf(Date);
    const back = importPlan("plan.xlsx", x.data, { base: example });
    expect(back.format).toBe("xlsx");
    sameSchedule(example, back.committed);
  });

  test("without a base plan, a spreadsheet import uses the standard calendar", () => {
    const plain = validateText(example.text.replace(/calendars:[\s\S]*?\n(?=resources:)/, ""));
    const back = importPlan("plan.csv", text(exportPlan(plain, "csv").data));
    sameSchedule(plain, back.committed);
  });

  test("MS Project's own CSV export (row-number predecessors, US dates, outline levels)", () => {
    const csv = [
      "ID,Name,Duration,Start,Finish,Predecessors,Outline Level,Resource Names,% Complete",
      '1,Design,6 days,Mon 11/2/26 8:00 AM,Mon 11/9/26 5:00 PM,,1,,50%',
      '2,Mockups,3 days,Mon 11/2/26 8:00 AM,Wed 11/4/26 5:00 PM,,2,Ada [50%],100%',
      '3,Review,3 days,Thu 11/5/26 8:00 AM,Mon 11/9/26 5:00 PM,2,2,"Ada,Bob",',
      '4,Build,5 days,Tue 11/10/26 8:00 AM,Mon 11/16/26 5:00 PM,"2SS+2 days,3",1,Bob,',
      "5,Ship,0 days,Mon 11/16/26 5:00 PM,Mon 11/16/26 5:00 PM,4,1,,",
    ].join("\n");
    const r = importPlan("msp.csv", csv);
    const c = r.committed;
    const t = (n: string) => c.project.tasks.find((x) => x.name === n)!;
    expect(t("Review").parent).toBe(t("Design").id);
    expect(t("Build").after.map((d) => [d.from, d.type, d.lag.kind === "work" ? d.lag.minutes : null])).toEqual([[t("Mockups").id, "SS", 960], [t("Review").id, "FS", 0]]);
    expect(t("Ship").kind).toBe("milestone");
    expect(t("Mockups").assign).toEqual([{ resource: "ada", units: 0.5 }]);
    expect(formatDate(c.schedule.tasks.get(t("Build").id)!.start)).toBe("2026-11-10");
    expect(formatDate(c.schedule.finish)).toBe("2026-11-16");
  });
});

describe("Jira", () => {
  test("export follows the CSV importer's hierarchy and link columns", () => {
    const r = exportPlan(example, "jira-csv");
    const sheet = parseCsv(text(r.data));
    expect(sheet.header.slice(0, 7)).toEqual(["Work item ID", "Parent", "Summary", "Work type", "Status", "Start date", "Due date"]);
    expect(sheet.header.filter((h) => h === "Blocks").length).toBeGreaterThan(0);
    const row = (name: string) => sheet.rows.find((x) => x[2] === name)!;
    expect(row("Discovery")[3]).toBe("Epic");
    expect(row("Kickoff workshop")[3]).toBe("Task");
    expect(row("Kickoff workshop")[1]).toBe(row("Discovery")[0]);
    expect(row("easy")[3]).toBe("Sub-task"); // under Content audit
    expect(row("Kickoff workshop")[4]).toBe("Done");
    expect(row("Kickoff workshop").slice(9)).toContain(row("Stakeholder interviews")[0]!); // kickoff blocks interviews
  });

  test("imported into the plan, matching tasks keep their ids and the plan keeps its name", () => {
    const back = importPlan("jira.csv", text(exportPlan(example, "jira-csv").data), { base: example });
    expect(back.committed.project.name).toBe("Website relaunch");
    expect(back.committed.project.tasks.map((t) => t.id)).toEqual(example.project.tasks.map((t) => t.id));
    expect([...back.committed.project.resources.keys()]).toEqual([]); // Jira CSV carries no assignees
    const xml = importPlan("plan.xml", exportPlan(example, "mspdi").data as string, { base: example });
    expect([...xml.committed.project.resources.keys()].sort()).toEqual(["jules", "maya", "omar", "sam"]);
  });

  test("round-trips its own export", () => {
    const back = importPlan("jira.csv", text(exportPlan(example, "jira-csv").data));
    expect(back.flavor).toBe("jira");
    const c = back.committed;
    const t = (n: string) => c.project.tasks.find((x) => x.name === n)!;
    expect(t("Stakeholder interviews").after.map((d) => d.from)).toContain(t("Kickoff workshop").id);
    expect(t("Kickoff workshop").parent).toBe(t("Discovery").id);
    expect(t("Kickoff workshop").progress).toBe(100);
  });

  test("imports Jira's native export columns", () => {
    const csv = [
      "Summary,Issue key,Issue id,Parent id,Issue Type,Status,Custom field (Start date),Due date,Outward issue link (Blocks),Inward issue link (Blocks)",
      "Checkout v2,SHOP-1,10001,,Epic,In Progress,,,,",
      "Payment API,SHOP-2,10002,10001,Story,Done,02/Nov/26,06/Nov/26,SHOP-3,",
      "Checkout UI,SHOP-3,10003,10001,Story,To Do,09/Nov/26,13/Nov/26,,",
      "Load test,SHOP-4,10004,10001,Task,To Do,16/Nov/26,17/Nov/26,,SHOP-3",
    ].join("\n");
    const c = importPlan("jira-export.csv", csv).committed;
    const t = (n: string) => c.project.tasks.find((x) => x.name === n)!;
    expect(t("Payment API").id).toBe("shop-2");
    expect(t("Checkout UI").after[0]!.from).toBe("shop-2");
    expect(t("Load test").after[0]!.from).toBe("shop-3");
    expect(t("Payment API").parent).toBe("shop-1");
    expect(t("Payment API").progress).toBe(100);
    expect(formatDate(c.schedule.tasks.get("shop-4")!.finish)).toBe("2026-11-17");
  });
});

describe("Asana, TeamGantt, Wrike", () => {
  test("Asana: top-level phases become sections; dependencies by name", () => {
    const r = exportPlan(example, "asana-csv");
    const sheet = parseCsv(text(r.data));
    expect(sheet.rows.some((x) => x[0] === "Discovery")).toBe(false); // a section, not a task
    const row = sheet.rows.find((x) => x[0] === "Stakeholder interviews")!;
    expect(row[1]).toBe("Discovery");
    expect(row[7]).toBe("Kickoff workshop");
    const back = importPlan("asana.csv", text(r.data)).committed;
    const t = (n: string) => back.project.tasks.find((x) => x.name === n)!;
    expect(back.project.tasks.find((x) => x.name === "Discovery")?.kind).toBe("summary");
    expect(t("Stakeholder interviews").after[0]!.from).toBe(t("Kickoff workshop").id);
    expect(t("easy").parent).toBe(t("Content audit").id);
  });

  test("TeamGantt: WBS numbering with the project as 1", () => {
    const r = exportPlan(example, "teamgantt-csv");
    const sheet = parseCsv(text(r.data));
    expect(sheet.rows[0]!.slice(0, 2)).toEqual(["1", "Website relaunch"]);
    expect(sheet.rows[2]![0]).toBe("1.1.1");
    const back = importPlan("tg.csv", text(r.data));
    expect(back.flavor).toBe("teamgantt");
    expect(back.committed.project.name).toBe("Website relaunch");
    const t = (n: string) => back.committed.project.tasks.find((x) => x.name === n)!;
    expect(t("Stakeholder interviews").after[0]!.from).toBe(t("Kickoff workshop").id);
    expect(t("Kickoff workshop").parent).toBe(t("Discovery").id);
  });

  test("Wrike: keys, parent task and 'depends on' codes", () => {
    const r = exportPlan(example, "wrike-xlsx");
    const sheet = readXlsx(r.data as Uint8Array);
    expect(sheet.header).toEqual(["key", "parent task", "title", "status", "priority", "assigned to", "start date", "duration", "end date", "depends on", "start date constraint", "description"]);
    const row = (n: string) => sheet.rows.find((x) => x[2] === n)!;
    expect(row("Design system")[9]).toBe(`${row("Information architecture")[0]}SS+2d`);
    const back = importPlan("wrike.xlsx", r.data);
    expect(back.flavor).toBe("wrike");
    const t = (n: string) => back.committed.project.tasks.find((x) => x.name === n)!;
    expect(t("Design system").after[0]).toMatchObject({ from: t("Information architecture").id, type: "SS" });
  });
});

describe("calendar and JSON", () => {
  test("ICS has milestones, deadlines and phases", () => {
    const ics = text(exportPlan(example, "ics").data);
    expect(ics).toStartWith("BEGIN:VCALENDAR\r\n");
    expect(ics).toContain("SUMMARY:◆ Go live");
    expect(ics).toContain("SUMMARY:Deadline: Go live");
    expect(ics).toContain("SUMMARY:Discovery");
  });

  test("JSON carries the computed schedule and drivers", () => {
    const j = JSON.parse(text(exportPlan(example, "json").data));
    const qa = j.tasks.find((t: { id: string }) => t.id === "qa");
    expect(qa.after).toEqual(["search", "migration", "analytics"]);
    expect(qa.drivers.length).toBeGreaterThan(0);
  });
});
