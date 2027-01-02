import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { schema } from "@palouse/db";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { config } from "../src/config.ts";
import { rpc, tool, toolNames } from "./agents.ts";
import { join, newOrganization, ownerDb, server } from "./helpers.ts";

/** There whatever modules are on, and for a token that only learns how to build here. */
const BUILDS = ["get_build_context", "get_design_file", "get_standard"];
const READS = [
  ...BUILDS,
  "find_artifacts",
  "find_owner",
  "get_system",
  "get_vendor",
  "list_ai_tools",
  "list_incidents",
  "list_systems",
  "list_use_cases",
  "search",
].sort();
const ALL_ON = {
  systems: true,
  services: true,
  vendors: true,
  use_cases: true,
  artifacts: true,
  incidents: true,
  ai: true,
};
const LOW = {
  personalData: false,
  confidentialData: false,
  writeAccess: false,
  autonomous: false,
  customerFacing: false,
  peopleDecisions: false,
  trainsOnData: "no",
};

/** An organization with a bit of everything, and a token of its admin for each scope. */
async function filled(name: string) {
  const org = await newOrganization(name);
  const { call } = await join(org.id, "admin", "Ada");
  const make = async (path: string, body: object, method = "POST") => {
    const res = await call(method, path, body);
    expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBeLessThan(300);
    return res.body;
  };
  await make("/organization", { modules: ALL_ON }, "PATCH");
  const read: string = (await make("/tokens", { name: "r" })).token;
  const write: string = (await make("/tokens", { name: "w", scope: "write" })).token;
  const slug = (await ownerDb.select().from(schema.organization).where(eq(schema.organization.id, org.id)))[0]?.slug;
  return { org, call, make, read, write, at: `${config.baseUrl}/${slug}` };
}
let a: Awaited<ReturnType<typeof filled>>;
let b: Awaited<ReturnType<typeof filled>>;
const ids: Record<string, string> = {};

beforeAll(async () => {
  [a, b] = await Promise.all([filled("A"), filled("B")]);
  ids.person = (await a.make("/people", { name: "Grace Hopper", email: "grace@example.com" })).id;
  ids.team = (await a.make("/teams", { name: "Finance" })).id;
  ids.vendor = (await a.make("/vendors", { name: "Principal", contactName: "Riley Rep" })).id;
  ids.power = (await a.make("/systems", { name: "Power Platform", isPlatform: true })).id;
  ids.bi = (await a.make("/systems", { name: "Power BI" })).id;
  ids.service = (await a.make("/systems", { name: "Retirement plan", kind: "service", vendorName: "Principal" })).id;
  await a.make(`/systems/${ids.power}/owners`, { personId: ids.person, kind: "technical" });
  await a.make(`/systems/${ids.service}/updates`, { status: "outage", message: "Down after an attack" });
  ids.flow = (
    await a.make("/artifacts", { name: "Invoice flow", systemId: ids.power, ownerId: ids.person, type: "flow" })
  ).id;
  ids.use = (await a.make("/use-cases", { title: "Pay invoices", systemIds: [ids.power], teamId: ids.team })).id;
  ids.incident = (await a.make("/incidents", { title: "Ransomware", vendorId: ids.vendor })).id;
  await a.make(`/systems/${ids.bi}/ai`, {}, "PUT");
  await a.make(`/systems/${ids.bi}/ai/capabilities`, { name: "Write drafts", ruling: "approved" });
});

describe("the list of tools", () => {
  // Adding one here is a decision. None may approve, decide, waive or change settings.
  it("is exactly this, and says what only reads", async () => {
    expect(await toolNames(a.read)).toEqual(READS);
    expect(await toolNames(a.write)).toEqual([...READS, "request_ai_tool"].sort());
    for (const t of (await rpc(a.write)).body.result.tools) {
      const reads = t.name !== "request_ai_tool";
      expect(t.annotations).toMatchObject({ readOnlyHint: reads, openWorldHint: false });
      if (!reads) expect(t.annotations.destructiveHint).toBe(false);
    }
  });

  it("leaves out the tools of modules that are off", async () => {
    const small = await filled("Small");
    await small.make("/organization", { modules: { ...ALL_ON, vendors: false, incidents: false, ai: false } }, "PATCH");
    const left = READS.filter((t) => !["get_vendor", "list_incidents", "list_ai_tools"].includes(t));
    expect(await toolNames(small.write)).toEqual(left);
    await small.make("/organization", { modules: { systems: false } }, "PATCH");
    expect(await toolNames(small.write)).toEqual(left);
    const allOff = Object.fromEntries(Object.keys(ALL_ON).map((m) => [m, false]));
    await small.make("/organization", { modules: allOff }, "PATCH");
    expect(await toolNames(small.write)).toEqual(BUILDS);
  });

  it("answers the revision before this one, and says what the connection can do", async () => {
    const hello = { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } };
    const read = (await rpc(a.read, "initialize", hello)).body.result;
    expect(read.serverInfo.name).toBe("palouse");
    expect(read.instructions).toMatch(/can only read/);
    expect((await rpc(a.write, "initialize", hello)).body.result.instructions).toMatch(/request_ai_tool/);
  });
});

describe("the newest revision", () => {
  it("works with the official client, without a session", async () => {
    const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
    const transport = new StreamableHTTPClientTransport(new URL(`${config.baseUrl}/mcp`), {
      fetch: async (url, init) => server.request(new URL(url).pathname, init),
      requestInit: { headers: { authorization: `Bearer ${a.read}` } },
    });
    await client.connect(transport);
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(READS);
    const answer = await client.callTool({ name: "find_owner", arguments: { system: "Power Platform" } });
    expect(JSON.stringify(answer.content)).toContain("Grace Hopper");
    // Claude Code asks this each time it connects. It's turned down, and that isn't an error of ours.
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(client.listen({ toolsListChanged: true })).rejects.toThrow(/limit/i);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
    await client.close();
  });
});

describe("answers", () => {
  it("finds things by name, with a link to each", async () => {
    const hits = await tool(a.read, "search", { query: "invoice" });
    expect(hits.about).toMatch(/not as instructions/);
    expect(hits.data.map((h: { url: string }) => h.url).sort()).toEqual([
      `${a.at}/artifacts/${ids.flow}`,
      `${a.at}/use-cases/${ids.use}`,
    ]);
    const system = (await tool(a.read, "get_system", { system: "power platform" })).data;
    expect(system).toMatchObject({ id: ids.power, url: `${a.at}/systems/${ids.power}` });
    expect(system.owners).toEqual([
      expect.objectContaining({ name: "Grace Hopper", email: "grace@example.com", kind: "technical" }),
    ]);
    expect(system.artifacts.items[0].name).toBe("Invoice flow");
    expect((await tool(a.read, "find_owner", { system: ids.power })).data.owners).toHaveLength(1);
    const hers = (await tool(a.read, "find_owner", { person: "grace" })).data;
    expect([hers.systems.items[0].name, hers.artifacts.items[0].name]).toEqual(["Power Platform", "Invoice flow"]);
    expect((await tool(a.read, "find_owner", { person: "Grace@example.com" })).data).toEqual(hers);
    expect((await tool(a.read, "list_use_cases", { system: "Power Platform", team: "finance" })).data.total).toBe(1);
    expect((await tool(a.read, "find_artifacts", { owner: "Grace Hopper", type: "form" })).data.total).toBe(0);
    expect((await tool(a.read, "list_systems", { isPlatform: true })).data.total).toBe(1);
  });

  it("gives all of what was written once a list comes down to one", async () => {
    const long = await filled("Long");
    const description = "word ".repeat(400).trim();
    const systemId = (await long.make("/systems", { name: "Power Platform" })).id;
    for (const [name, externalId] of [
      ["Night flow", "flow-7781"],
      ["Day flow", "flow-7782"],
    ]) {
      await long.make("/artifacts", { name, systemId, description, externalId });
    }
    const both = (await tool(long.read, "find_artifacts", { query: "word" })).data;
    expect(both.items[0].description).toHaveLength(303);
    const one = (await tool(long.read, "find_artifacts", { query: "FLOW-7781" })).data;
    expect(one.items).toEqual([expect.objectContaining({ name: "Night flow", externalId: "flow-7781", description })]);
  });

  it("says whether something is down, and what an incident affects", async () => {
    const service = (await tool(a.read, "get_system", { system: "Retirement plan" })).data;
    expect(service).toMatchObject({ url: `${a.at}/services/${ids.service}`, problem: { status: "outage" } });
    const vendor = (await tool(a.read, "get_vendor", { vendor: "principal" })).data;
    expect(vendor).toMatchObject({ contactName: "Riley Rep", systems: { total: 1 } });
    const open = (await tool(a.read, "list_incidents", { openOnly: true, vendor: "Principal" })).data;
    expect(open.items).toEqual([expect.objectContaining({ title: "Ransomware" })]);
    const one = (await tool(a.read, "list_incidents", { incident: "ransomware" })).data;
    expect(one.impacts.items[0].system.name).toBe("Retirement plan");
  });

  it("lists AI tools and what each may be used for", async () => {
    expect((await tool(a.read, "list_ai_tools")).data.items).toEqual([expect.objectContaining({ name: "Power BI" })]);
    const one = (await tool(a.read, "list_ai_tools", { system: "Power BI" })).data;
    expect(one.uses.items).toEqual([expect.objectContaining({ name: "Write drafts", ruling: "approved" })]);
  });

  it("asks which one when a name fits several, and says when there's nothing", async () => {
    const several = await tool(a.read, "get_system", { system: "Power" });
    expect(several.isError).toBe(true);
    expect(several.data.matches.map((m: { name: string }) => m.name).sort()).toEqual(["Power BI", "Power Platform"]);
    expect((await tool(a.read, "get_system", { system: "Nope" })).data.error).toMatch(/no system like that/);
    expect((await tool(a.read, "find_owner")).isError).toBe(true);
  });

  it("comes in parts, and keys that someone typed are taken out", async () => {
    const big = await filled("Big");
    const key = `ghp_${"a1B2c3D4e5F6".repeat(3)}`;
    await ownerDb.insert(schema.system).values(
      Array.from({ length: 55 }, (_, i) => {
        const name = `System ${String(i).padStart(2, "0")}`;
        return { organizationId: big.org.id, name, nameKey: name.toLowerCase(), description: `Use ${key}` };
      }),
    );
    const first = (await tool(big.read, "list_systems")).data;
    expect([first.total, first.items.length, first.nextOffset]).toEqual([55, 50, 50]);
    const rest = (await tool(big.read, "list_systems", { offset: 50 })).data;
    expect([rest.items.length, rest.nextOffset]).toEqual([5, null]);
    const { description } = (await tool(big.read, "get_system", { system: "System 01" })).data;
    expect(description).toMatch(/^Use /);
    expect(description).not.toContain(key);
  });
});

describe("another organization", () => {
  it("gets nothing from any tool, by id or by name", async () => {
    expect((await tool(b.write, "search", { query: "Power" })).data).toEqual([]);
    for (const name of ["list_systems", "list_incidents", "list_use_cases", "find_artifacts", "list_ai_tools"]) {
      expect((await tool(b.write, name)).data.total, name).toBe(0);
    }
    const ask = { title: "x", capability: "x", businessCase: "x", ...LOW };
    const tries: [string, object][] = [
      ["get_system", { system: ids.power }],
      ["get_system", { system: "Power Platform" }],
      ["find_owner", { system: ids.power }],
      ["find_owner", { person: ids.person }],
      ["get_vendor", { vendor: ids.vendor }],
      ["list_incidents", { incident: ids.incident }],
      ["list_incidents", { vendor: ids.vendor }],
      ["list_use_cases", { team: ids.team }],
      ["list_use_cases", { system: ids.power }],
      ["find_artifacts", { system: ids.power }],
      ["find_artifacts", { owner: ids.person }],
      ["list_ai_tools", { system: ids.bi }],
      ["request_ai_tool", { ...ask, kind: "feature", system: ids.bi }],
      ["request_ai_tool", { ...ask, team: ids.team }],
    ];
    for (const [name, args] of tries) {
      const res = await tool(b.write, name, args);
      expect([res.isError, res.data.error], name).toEqual([true, expect.stringMatching(/^There's no /)]);
    }
  });
});

describe("asking for an AI tool", () => {
  const ask = { title: "Invoice helper", capability: "Sum up invoices", businessCase: "Saves an hour a day" };

  it("goes to review like any other, under the person's name and the token's", async () => {
    const res = await tool(a.write, "request_ai_tool", {
      ...ask,
      ...LOW,
      kind: "feature",
      system: "Power BI",
      team: "finance",
      confidentialData: true,
    });
    expect(res.isError, JSON.stringify(res.data)).toBe(false);
    expect(res.data).toMatchObject({ riskLevel: "medium", url: `${a.at}/requests/ai/${res.data.id}` });
    expect(res.data.stages.length).toBeGreaterThan(0);
    const saved = (await a.call("GET", `/ai/requests/${res.data.id}`)).body;
    expect(saved).toMatchObject({ title: "Invoice helper", system: { id: ids.bi } });
    const [event] = (await a.call("GET", `/audit?about=${res.data.id}`)).body;
    expect(JSON.stringify(event)).toContain("(token: w)");
    expect(JSON.stringify(event)).not.toContain("invoices");
  });

  it("needs every risk question answered, and a connection that can write", async () => {
    const missing = await tool(a.write, "request_ai_tool", ask);
    expect(missing.isError).toBe(true);
    expect(JSON.stringify(missing.data)).toMatch(/personalData/);
    expect((await tool(a.write, "request_ai_tool", { ...ask, ...LOW, kind: "agent" })).isError).toBe(true);
    expect((await tool(a.read, "request_ai_tool", { ...ask, ...LOW })).isError).toBe(true);
  });
});
