import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { XMLParser } from "fast-xml-parser";
import type { Cell, Sheet } from "./table";

/*
 * Minimal Office Open XML spreadsheet support: one sheet, strings/numbers/dates.
 * Dates are written as Excel serial numbers with a yyyy-mm-dd style, so every spreadsheet app shows real dates.
 */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);

const colName = (i: number) => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

export function writeXlsx(sheetName: string, header: string[], rows: Cell[][]): Uint8Array {
  const cell = (v: Cell, ref: string, bold = false) => {
    if (v === null || v === undefined || v === "") return "";
    if (v instanceof Date) {
      const serial = (v.getTime() - EXCEL_EPOCH) / 864e5;
      const hasTime = v.getUTCHours() || v.getUTCMinutes();
      return `<c r="${ref}" s="${hasTime ? 3 : 2}"><v>${serial}</v></c>`;
    }
    if (typeof v === "number") return `<c r="${ref}"${bold ? ' s="1"' : ""}><v>${v}</v></c>`;
    return `<c r="${ref}" t="inlineStr"${bold ? ' s="1"' : ""}><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
  };
  const all = [header, ...rows];
  const sheetRows = all
    .map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => cell(v, `${colName(ci)}${ri + 1}`, ri === 0)).join("")}</row>`)
    .join("");
  const widths = header
    .map((h, i) => {
      const w = Math.min(60, Math.max(h.length, ...rows.map((r) => (r[i] instanceof Date ? 12 : String(r[i] ?? "").length))) + 2);
      return `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`;
    })
    .join("");

  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ),
    "xl/workbook.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${esc(sheetName.slice(0, 31).replace(/[\\/?*[\]:]/g, " "))}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    ),
    "xl/styles.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    ),
    "xl/worksheets/sheet1.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths}</cols><sheetData>${sheetRows}</sheetData></worksheet>`,
    ),
  };
  return zipSync(files, { level: 6 });
}

// ---------------- reading ----------------

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

export function isXlsx(bytes: Uint8Array): boolean {
  return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/** Read the first worksheet as a header row plus data rows. */
export function readXlsx(bytes: Uint8Array): Sheet {
  const zip = unzipSync(bytes);
  const read = (path: string) => (zip[path] ? strFromU8(zip[path]!) : undefined);
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@", parseTagValue: false, trimValues: false, isArray: (n) => ["sheet", "Relationship", "si", "r", "row", "c", "xf", "numFmt"].includes(n) });
  type X = Record<string, any>;

  const wb = parser.parse(read("xl/workbook.xml") ?? "") as X;
  const firstSheet = wb.workbook?.sheets?.sheet?.[0];
  const rels = parser.parse(read("xl/_rels/workbook.xml.rels") ?? "") as X;
  const rel = (rels.Relationships?.Relationship ?? []).find((r: X) => r["@Id"] === firstSheet?.["@r:id"]);
  const target = rel ? String(rel["@Target"]).replace(/^\/?(xl\/)?/, "xl/") : "xl/worksheets/sheet1.xml";
  const sheetXml = read(target);
  if (!sheetXml) throw new Error("the spreadsheet has no worksheet");

  const textOf = (n: unknown): string => {
    if (n === undefined || n === null) return "";
    if (typeof n === "string" || typeof n === "number") return String(n);
    const o = n as X;
    if ("#text" in o) return String(o["#text"]);
    return "";
  };
  const shared = ((parser.parse(read("xl/sharedStrings.xml") ?? "") as X).sst?.si ?? []).map((si: X) =>
    si.t !== undefined ? textOf(si.t) : (si.r ?? []).map((r: X) => textOf(r.t)).join(""),
  );

  // Which style indexes are dates.
  const styles = parser.parse(read("xl/styles.xml") ?? "") as X;
  const custom = new Map<number, string>((styles.styleSheet?.numFmts?.numFmt ?? []).map((f: X) => [Number(f["@numFmtId"]), String(f["@formatCode"])]));
  const dateStyle = (styles.styleSheet?.cellXfs?.xf ?? []).map((xf: X) => {
    const id = Number(xf["@numFmtId"] ?? 0);
    const code = custom.get(id);
    return BUILTIN_DATE_FORMATS.has(id) || (!!code && /[dmy]/i.test(code.replace(/\[[^\]]*\]|"[^"]*"/g, "")) && !/^[#0.,%\s]+$/.test(code));
  });

  const ws = parser.parse(sheetXml) as X;
  const grid: Cell[][] = [];
  for (const row of ws.worksheet?.sheetData?.row ?? []) {
    const r = Number(row["@r"]) - 1;
    const line: Cell[] = (grid[r] = []);
    let next = 0;
    for (const c of row.c ?? []) {
      const ref = String(c["@r"] ?? "");
      const col = ref ? ref.replace(/\d+/g, "").split("").reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : next;
      next = col + 1;
      const t = c["@t"];
      let v: Cell = null;
      if (t === "s") v = shared[Number(textOf(c.v))] ?? "";
      else if (t === "inlineStr") v = c.is?.t !== undefined ? textOf(c.is.t) : (c.is?.r ?? []).map((x: X) => textOf(x.t)).join("");
      else if (t === "str" || t === "e") v = textOf(c.v);
      else if (t === "b") v = textOf(c.v) === "1" ? "TRUE" : "FALSE";
      else if (c.v !== undefined) {
        const n = Number(textOf(c.v));
        v = dateStyle[Number(c["@s"] ?? 0)] ? new Date(Math.round((EXCEL_EPOCH + n * 864e5) / 60000) * 60000) : n;
      }
      line[col] = v;
    }
  }
  const rows = grid.filter((r) => r && r.some((v) => v !== null && v !== undefined && String(v).trim() !== "")).map((r) => Array.from(r, (v) => v ?? null));
  return { header: (rows[0] ?? []).map((h) => String(h ?? "").trim()), rows: rows.slice(1) };
}
