import { schema } from "@palouse/db";
import type { AgentFiles } from "@palouse/schemas";
import { beforeAll, describe, expect, it } from "vitest";
import { type Client, join, newOrganization, ownerDb } from "./helpers.ts";

let orgId: string;
let admin: Client;
let member: Client;
let appId: string;
beforeAll(async () => {
  orgId = (await newOrganization("Agent files")).id;
  admin = (await join(orgId, "admin")).call;
  member = (await join(orgId, "member")).call;
  appId = (await admin("POST", "/apps", { name: "Load board", riskTier: "team" })).body.id;
});

const files = async (call = admin): Promise<AgentFiles> => (await call("GET", `/apps/${appId}/agent-files`)).body;
const agents = async () => (await files()).files.find((f) => f.format === "agents")?.text ?? "";
const addPolicy = async (title: string, guidance: string) => {
  const sent = await admin("POST", "/standards", { title, guidance, required: true });
  expect(sent.status, JSON.stringify(sent.body)).toBeLessThan(300);
};
const scanSaw = (agentFiles: typeof schema.scan.$inferInsert.agentFiles) =>
  ownerDb.insert(schema.scan).values({
    organizationId: orgId,
    appId,
    status: "done",
    trigger: "manual",
    folder: "",
    uploadHash: "0".repeat(64),
    agentFiles: agentFiles ?? null,
  });

describe("files for coding agents", () => {
  it("have what's published, and the same bytes each time", async () => {
    await addPolicy("Sign-in", "Use the company account.");
    const text = await agents();
    expect(text).toContain("Use the company account.");
    expect(text).toContain("Release rules for the team risk tier");
    expect(await agents()).toBe(text);
  });

  it("say when a copy in the repo is old, changed or broken, to whoever can see the code", async () => {
    expect((await files()).copies).toBeNull();
    const from = /from=([0-9a-f]{16})/.exec(await agents())?.[1] ?? "";
    await scanSaw([
      { path: "AGENTS.md", from, edited: false },
      { path: "web/AGENTS.md", from, edited: true },
      { path: "old/AGENTS.md", from: "0".repeat(16), edited: true },
      { path: "CLAUDE.md", from: null, edited: false },
    ]);
    expect((await files()).copies?.map((c) => c.state)).toEqual(["current", "edited", "outdated", "broken"]);
    expect((await files(member)).copies).toBeNull();
    expect((await files(member)).files).toHaveLength(4);
    await addPolicy("Backups", "Keep one for 30 days.");
    expect((await files()).copies?.[0]).toEqual({ path: "AGENTS.md", state: "outdated" });
  });
});
