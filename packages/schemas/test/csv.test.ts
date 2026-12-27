import { describe, expect, it } from "vitest";
import { parseCsv, toCsv, unguarded } from "../src/csv.ts";

describe("CSV", () => {
  it("reads quotes, commas, both line endings and a byte order mark", () => {
    const text = '\uFEFFName,Notes\r\n"Acme, Inc","Said ""hi""\nthen left"\r\nSolo,\r\n\r\n';
    expect(parseCsv(text)).toEqual([["Name", "Notes"], ["Acme, Inc", 'Said "hi"\nthen left'], ["Solo", ""], [""]]);
    expect(parseCsv("a\rb")).toEqual([["a"], ["b"]]);
    expect(parseCsv('5" pipe,x')).toEqual([['5" pipe', "x"]]);
    expect(parseCsv("")).toEqual([]);
  });

  it("writes what a spreadsheet would run as text, and gives it back unchanged", () => {
    expect(
      toCsv([
        ["A", "B"],
        ["=HYPERLINK(1)", 'x"y'],
      ]),
    ).toBe('A,B\r\n\'=HYPERLINK(1),"x""y"\r\n');
    const cells = ["=1", "'=1", "''=1", "+1", "-", "@x", "\tx", "'quoted'", "it's", "plain", 'a "b", c', "two\nlines"];
    const [row = []] = parseCsv(toCsv([cells]));
    expect(row.map(unguarded)).toEqual(cells);
    for (const cell of row) expect(cell).not.toMatch(/^[=+\-@\t\r]/);
  });
});
