import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Project } from "../src/checks/code.ts";
import { committedEnvFiles } from "../src/checks/env-files.ts";
import { basesOf, isApproved, like, readImage, unapprovedImages } from "../src/checks/images.ts";
import { addExcerpts, type Sarif, withoutValue } from "../src/excerpts.ts";
import { readSettings } from "../src/settings.ts";

const projectOf = (files: Record<string, string>) => {
  const project = new Project();
  for (const [path, text] of Object.entries(files)) project.add(path, text);
  return project;
};

describe("settings files in the repo", () => {
  const check = (files: Record<string, string>) => committedEnvFiles(projectOf(files));

  it("reports one with values, by the names of its settings", () => {
    const [hit, ...rest] = check({
      ".env": "# notes\nDB_HOST=db.internal-7\nexport LOG_LEVEL='chatty-9'\nEMPTY=\nQUOTED=\"\"\nLATER= # none yet\n",
    });
    expect(rest).toEqual([]);
    expect(hit).toMatchObject({ path: ".env", line: 1, severity: "medium" });
    expect(hit?.message).toContain("2 settings their values: DB_HOST, LOG_LEVEL.");
    expect(hit?.message).toContain(".gitignore");
    expect(JSON.stringify(hit)).not.toMatch(/internal-7|chatty-9/);
  });
  it("reads every kind of name, in any folder", () => {
    const names = [".env.local", ".env.production", "apps/web/.env"];
    expect(check(Object.fromEntries(names.map((n) => [n, "A=1"]))).map((h) => h.path)).toEqual(names);
  });
  it.each([".env.example", ".env.sample", ".env.template", ".env.local.example", ".env.example.local", ".env.vault"])(
    "leaves out %s",
    (name) => expect(check({ [name]: "A=1" })).toEqual([]),
  );
  it("leaves out files with no values, or only encrypted ones", () => {
    expect(check({ ".env": "A=\nB=''\n", ".env.production": 'KEY="encrypted:BD0x"' })).toEqual([]);
  });
  it("counts one that only holds what browsers get as low", () => {
    expect(check({ ".env": "VITE_API=x\nVITE_SITE=y" })[0]?.severity).toBe("low");
    expect(check({ ".env": "VITE_API=x\nDB=y" })[0]?.severity).toBe("medium");
  });
});

describe("excerpts of settings files", () => {
  it("shows names and comments, and no values", () => {
    expect(
      ["A=secret", "# B=old", "# a note", "", "export C = 'x'", "rest-of-a-long-value", "D="].map(withoutValue),
    ).toEqual([
      "A=[value hidden]",
      "# B=[value hidden]",
      "# a note",
      "",
      "export C =[value hidden]",
      "[value hidden]",
      "D=",
    ]);
  });
  it("hides the settings around a leaked key", async () => {
    const box = await mkdtemp(join(tmpdir(), "excerpt-"));
    await writeFile(join(box, ".env"), "HOST=inside-7\nKEY=leaked-8\nWORD=hidden-9\n");
    const sarif: Sarif = {
      version: "2.1.0",
      runs: [
        {
          results: [
            {
              ruleId: "k",
              locations: [{ physicalLocation: { artifactLocation: { uri: ".env" }, region: { startLine: 2 } } }],
            },
          ],
        },
      ],
    };
    await addExcerpts(sarif, box, []);
    await rm(box, { recursive: true });
    expect(JSON.stringify(sarif)).toContain("HOST=[value hidden]");
    expect(JSON.stringify(sarif)).not.toMatch(/inside-7|leaked-8|hidden-9/);
  });
});

const approved = (image: string, ...list: string[]) => {
  const read = readImage(image);
  if (!read) throw new Error(image);
  return isApproved(read, list);
};
const digest = `sha256:${"a".repeat(64)}`;

describe("approved base images", () => {
  it("knows one image by its short and full names", () => {
    const full = { name: "docker.io/library/node", tag: "22", digest: null };
    for (const name of [
      "node:22",
      "docker.io/library/node:22",
      "docker.io/node:22",
      "index.docker.io/library/node:22",
    ]) {
      expect(readImage(name)).toEqual(full);
      for (const other of ["node:22", "docker.io/library/node:22"]) expect(approved(name, other)).toBe(true);
    }
    expect(readImage("localhost:5000/a/b")).toEqual({ name: "localhost:5000/a/b", tag: null, digest: null });
    expect(readImage(`ghcr.io/a/b:1@${digest}`)).toEqual({ name: "ghcr.io/a/b", tag: "1", digest });
  });
  it("compares tags and registries", () => {
    expect(approved("node:22-alpine", "node:22-*")).toBe(true);
    expect(approved("node:22", "node:22-*")).toBe(false);
    expect(approved("node:20-alpine", "node:22-*")).toBe(false);
    expect(approved("node", "node:22")).toBe(false);
    expect(approved("node", "node:latest")).toBe(true);
    expect(approved("node:20", "node")).toBe(true);
    expect(approved("evil/node:22", "node:22")).toBe(false);
    expect(approved("evil.io/library/node:22", "node:22")).toBe(false);
    expect(approved("registry.example.com/base/web:3", "registry.example.com/base/*")).toBe(true);
    expect(approved("registry.example.com.evil.io/base/web:3", "registry.example.com/base/*")).toBe(false);
  });
  it("compares digests", () => {
    expect(approved(`node@${digest}`, "node")).toBe(true);
    expect(approved(`node@${digest}`, "node:22-*")).toBe(false);
    expect(approved(`node@${digest}`, `node@${digest}`)).toBe(true);
    expect(approved("node:22", `node:22@${digest}`)).toBe(false);
  });
  it("matches stars without getting slow", () => {
    expect(like("a*b*c", "a-b-b-c")).toBe(true);
    expect(like("ab*ba", "aba")).toBe(false);
    const start = performance.now();
    like("*a".repeat(70), "a".repeat(100_000));
    expect(performance.now() - start).toBeLessThan(500);
  });
  it("reads stages, ARG values, continued lines and heredocs", () => {
    const text = [
      "# syntax=docker/dockerfile:1",
      "ARG VERSION=22",
      `ARG BASE="node:\${VERSION}-slim"`,
      "ARG ASKED",
      `FROM --platform=$BUILDPLATFORM \${BASE} AS build`,
      "ARG VERSION=9",
      "RUN <<EOF",
      "FROM not-an-image",
      "EOF",
      "from Build as next",
      "FROM scratch",
      "FROM \\",
      `  python:\${PY:-3.13}`,
      `FROM \${ASKED}`,
      "FROM alpine:$VERSION",
    ].join("\n");
    expect(basesOf(text)).toEqual([
      { line: 5, image: "node:22-slim" },
      { line: 12, image: "python:3.13" },
      { line: 14, image: null },
      { line: 15, image: "alpine:22" },
    ]);
  });
  it("reports what isn't on the list, and says which files it couldn't work out", () => {
    const project = projectOf({
      Dockerfile: "FROM node:22-alpine AS a\nFROM a\nFROM debian:12",
      "ops/api.Dockerfile": "ARG X\nFROM $X",
      "Dockerfile.dockerignore": "FROM nothing",
    });
    expect(unapprovedImages(project, [])).toEqual({ hits: [], unknown: [] });
    const { hits, unknown } = unapprovedImages(project, ["node:22-*"]);
    expect(hits).toMatchObject([{ path: "Dockerfile", line: 3, severity: "medium" }]);
    expect(hits[0]?.message).toContain("debian:12");
    expect(unknown).toEqual(["ops/api.Dockerfile"]);
  });
});

describe("what the server asks of a scan", () => {
  it("does nothing extra when it can't be read", () => {
    const nothing = { review: false, baseImages: [], standards: [] };
    for (const text of [undefined, "", "review", "null", '{"review":"yes","baseImages":"node"}']) {
      expect(readSettings(text)).toEqual(nothing);
    }
    expect(readSettings('{"review":true,"baseImages":["node",5]}')).toEqual({
      ...nothing,
      review: true,
      baseImages: ["node"],
    });
  });
});
