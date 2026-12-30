/** Reads CSV into rows of cells: quotes, quotes inside quotes, either kind of line ending and a byte order mark. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    rows.push(row);
    row = [];
    cell = "";
  };
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && cell === "") {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else cell += ch;
  }
  if (cell !== "" || row.length) endRow();
  return rows;
}

/** Spreadsheets run a cell that starts with one of these as a formula. */
const FORMULA = /^'*[=+\-@\t\r]/;

function csvCell(value: string | number | null | undefined): string {
  let text = String(value ?? "");
  if (FORMULA.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Anything a spreadsheet would run gets an apostrophe in front, which makes it text. */
export const toCsv = (rows: (string | number | null | undefined)[][]) =>
  rows.map((row) => `${row.map(csvCell).join(",")}\r\n`).join("");

/** Takes that apostrophe off again, so what was exported comes back the same. */
export const unguarded = (cell: string) => (cell.startsWith("'") && FORMULA.test(cell) ? cell.slice(1) : cell);

export const DATASETS = ["systems", "people", "vendors", "ai-inventory"] as const;
export type Dataset = (typeof DATASETS)[number];
type Column = {
  header: string;
  key: string;
  /** Other names for it, as other tools write them. */
  also?: string[];
  /** In exports so people can read it. An import leaves it alone. */
  exportOnly?: true;
};
/** The first column names the record. */
export const DATASET_COLUMNS: Record<Dataset, Column[]> = {
  systems: [
    { header: "Name", key: "name", also: ["system", "service"] },
    { header: "Kind", key: "kind", also: ["type"] },
    { header: "Vendor", key: "vendorName" },
    { header: "Category", key: "category" },
    { header: "Description", key: "description" },
    { header: "URL", key: "url", also: ["website", "link"] },
    { header: "Status page", key: "statusPageUrl", also: ["status page url"] },
    { header: "Lifecycle", key: "lifecycle", also: ["stage"] },
    { header: "Criticality", key: "criticality" },
    { header: "Platform", key: "isPlatform", also: ["is platform"] },
    { header: "Owners", key: "owners" },
    { header: "Renewal date", key: "renewalDate", also: ["renewal", "renews", "renews on"] },
    { header: "Notice days", key: "noticeDays", also: ["notice", "notice period"] },
    { header: "Cost", key: "cost" },
    { header: "Currency", key: "currency" },
    { header: "Cost period", key: "costPeriod", also: ["billing period"] },
    { header: "Seats", key: "seats", also: ["seat count", "licenses"] },
    { header: "Contract link", key: "contractUrl", also: ["contract", "contract url"] },
    { header: "Open status", key: "problem", exportOnly: true },
  ],
  people: [
    { header: "Name", key: "name", also: ["full name", "person"] },
    { header: "Email", key: "email", also: ["email address", "work email"] },
    { header: "Job title", key: "title", also: ["title", "role"] },
    { header: "Team", key: "team", also: ["department"] },
    { header: "Palouse access", key: "access", exportOnly: true },
  ],
  vendors: [
    { header: "Name", key: "name", also: ["vendor"] },
    { header: "Website", key: "website", also: ["url"] },
    { header: "Status page", key: "statusPageUrl", also: ["status page url"] },
    { header: "Security page", key: "securityUrl", also: ["security url", "security advisories", "trust center"] },
    { header: "Contact name", key: "contactName", also: ["contact", "account manager"] },
    { header: "Contact email", key: "contactEmail" },
    { header: "Contact phone", key: "contactPhone", also: ["phone"] },
    { header: "Notes", key: "notes" },
    { header: "Systems and services", key: "systems", exportOnly: true },
  ],
  "ai-inventory": [
    { header: "System", key: "name", also: ["name", "tool"] },
    { header: "Vendor", key: "vendor", exportOnly: true },
    { header: "Risk level", key: "riskLevel", also: ["risk", "risk tier"] },
    { header: "Review due", key: "reviewDue", also: ["next review", "review date"] },
    { header: "Expected users", key: "expectedUsers", also: ["target users"] },
    { header: "Conditions", key: "conditions", also: ["conditions of use"] },
    { header: "Notes", key: "notes" },
    { header: "Active users", key: "activeUsers", exportOnly: true },
    { header: "Licensed seats", key: "licensedSeats", exportOnly: true },
    { header: "Usage recorded on", key: "usageDay", exportOnly: true },
    { header: "Adoption", key: "adoption", exportOnly: true },
  ],
};

export const IMPORT_MAX_ROWS = 2_000;
export const IMPORT_MAX_CHARS = 2_000_000;
export type ImportAction = "create" | "update" | "unchanged" | "error";
export type ImportResult = {
  /** False for a preview, and when a row has a problem. Nothing was saved then. */
  applied: boolean;
  rows: {
    /** In the file, where the headings are line 1. */
    line: number;
    name: string;
    action: ImportAction;
    /** The headings of the columns that change something. */
    changes: string[];
    error: string | null;
  }[];
  counts: Record<ImportAction, number>;
  /** Headings in the file that Palouse doesn't read. */
  ignored: string[];
};
