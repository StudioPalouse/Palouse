import { expect, it } from "vitest";
import { lineDiff } from "../src/line-diff.ts";

const show = (a: string, b: string) =>
  lineDiff(a, b).map((l) => `${{ same: " ", added: "+", removed: "-" }[l.kind]}${l.text}`);

it("shows what changed, in order", () => {
  expect(show("a\nb\nc\n", "a\nx\nc\n")).toEqual([" a", "-b", "+x", " c"]);
  expect(show("a\nc", "a\nb\nc\nd")).toEqual([" a", "+b", " c", "+d"]);
  expect(show("a\na", "a")).toEqual([" a", "-a"]);
  expect(show("a\nb\nc\nd", "x\nb\ny\nd")).toEqual(["-a", "+x", " b", "-c", "+y", " d"]);
  expect(show("a\n", "a\n")).toEqual([" a"]);
});
it("copes with a long text that's all different", () => {
  const long = (c: string) => Array.from({ length: 5_000 }, (_, i) => c + i).join("\n");
  expect(lineDiff(long("a"), long("b"))).toHaveLength(10_000);
});
