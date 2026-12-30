import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createSafeRequest, isPrivateAddress, NotPublic, Refused, safeGet } from "../src/index.ts";

describe("the guarded client", () => {
  it("knows which addresses aren't public, however they're written", () => {
    const closed = [
      ...["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0"],
      ...["168.63.129.16", "224.0.0.1", "255.255.255.255"],
      ...["::", "::1", "fd00::1", "fdaa:0:1::3", "fe80::1", "ff02::1", "2002:7f00:1::", "64:ff9b::a00:1"],
      ...[
        "::ffff:10.0.0.1",
        "::ffff:7f00:1",
        "::ffff:a83f:8110",
        "::127.0.0.1",
        "::ffff:0:7f00:1",
        "64:ff9b:1::7f00:1",
      ],
      ...["localhost", "", "1.2.3"],
    ];
    for (const address of closed) expect([address, isPrivateAddress(address)]).toEqual([address, true]);
    for (const address of ["1.1.1.1", "8.8.8.8", "168.63.129.17", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
      expect([address, isPrivateAddress(address)]).toEqual([address, false]);
    }
  });

  it("refuses anything but public https on its usual port", async () => {
    const refused: [string, RegExp][] = [
      ["http://example.com/", /https/],
      ["ftp://example.com/", /https/],
      ["https://example.com:8443/", /443/],
      ["https://jo:secret@example.com/", /username/],
      ["https://127.0.0.1/", /public/],
      ["https://2130706433/", /public/],
      ["https://0x7f.1/", /public/],
      ["https://[::1]/", /public/],
      ["https://[::ffff:127.0.0.1]/", /public/],
      ["https://169.254.169.254/latest/meta-data", /public/],
      // This one is only found out when it's looked up.
      ["https://localhost/", /public/],
    ];
    for (const [url, why] of refused) await expect(safeGet(url)).rejects.toThrow(why);
    await expect(safeGet("not an address")).rejects.toThrow();
  });
});

describe("a request on the network", () => {
  /** What each name leads to, one answer after another. The last one stays. */
  let names: Record<string, string[][]>;
  /** What each address answers. */
  let sites: Record<string, { status?: number; headers?: Record<string, string>; body?: string }>;
  /** Every connection that was really made. */
  let reached: { ip: string; url: string; method: string }[];
  let server: Server;
  beforeAll(async () => {
    server = createServer((req, res) => {
      const site = sites[`${req.headers["x-scheme"]}//${req.headers.host}${req.url}`] ?? { status: 404 };
      res.writeHead(site.status ?? 200, site.headers).end(site.body ?? "");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  });
  afterAll(() => server.close());
  beforeEach(() => {
    [names, sites, reached] = [{}, {}, []];
  });
  const get = createSafeRequest({
    resolve: (host, _options, done) => {
      const answers = names[host] ?? [];
      const now = (answers.length > 1 ? answers.shift() : answers[0]) ?? [];
      if (!now.length) return done(Object.assign(new Error("No such name"), { code: "ENOTFOUND" }), []);
      done(
        null,
        now.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
      );
    },
    // Does what a real connection does: asks which address to use, then goes there. "There" is always our own server.
    send: (target, options, done) =>
      request(
        {
          ...options,
          host: "stand-in.test",
          port: (server.address() as AddressInfo).port,
          path: target.pathname,
          headers: { ...options.headers, host: target.hostname, "x-scheme": target.protocol },
          lookup: (_host, how, found) =>
            options.lookup?.(target.hostname, { ...how, all: false }, (error, address) => {
              if (error) return found(error, "");
              reached.push({ ip: String(address), url: target.href, method: options.method ?? "" });
              if (how.all) return found(null, [{ address: "127.0.0.1", family: 4 }]);
              found(null, "127.0.0.1", 4);
            }),
        },
        done,
      ),
  });

  it("goes to the address that was checked, and gives back what it says", async () => {
    names["app.example"] = [["93.184.215.14"]];
    sites["https://app.example/"] = { headers: { "content-type": "text/html; charset=utf-8", "x-a": "b" }, body: "Hi" };
    const got = await get("https://app.example/");
    expect(got).toMatchObject({ status: 200, contentType: "text/html", location: null, headers: { "x-a": "b" } });
    expect(got.body.toString()).toBe("Hi");
    expect(reached).toEqual([{ ip: "93.184.215.14", url: "https://app.example/", method: "GET" }]);
  });

  it("refuses a name when any of its addresses is private", async () => {
    names["mixed.example"] = [["93.184.215.14", "10.0.0.5"]];
    await expect(get("https://mixed.example/")).rejects.toThrow(NotPublic);
    expect(reached).toEqual([]);
  });

  it("checks again on every redirect, and when a name changes what it points to", async () => {
    names["app.example"] = [["93.184.215.14"], ["169.254.169.254"]];
    names["inside.example"] = [["fdaa::3"]];
    for (const to of [
      "https://app.example/again",
      "https://inside.example/",
      "https://169.254.169.254/latest/meta-data",
      "https://0xa9fea9fe/",
      "https://2852039166/",
      "https://0251.0376.0251.0376/",
      "https://[::ffff:a9fe:a9fe]/",
      "https://168.63.129.16/",
      "https://127.1/",
      "https://127.0.0.1./",
    ]) {
      names["app.example"] = [["93.184.215.14"], ["169.254.169.254"]];
      reached = [];
      sites["https://app.example/"] = { status: 302, headers: { location: to } };
      await expect(get("https://app.example/"), to).rejects.toThrow(NotPublic);
      expect(reached, to).toHaveLength(1);
    }
  });

  it("stops after too many redirects, and won't leave https unless it's told to", async () => {
    names["app.example"] = [["93.184.215.14"]];
    sites["https://app.example/"] = { status: 301, headers: { location: "/" } };
    await expect(get("https://app.example/")).rejects.toThrow(/redirects/);
    sites["https://app.example/"] = { status: 301, headers: { location: "http://app.example/" } };
    await expect(get("https://app.example/")).rejects.toThrow(/https/);
    sites["http://app.example/"] = { body: "plain" };
    expect((await get("https://app.example/", { plain: true })).url).toBe("http://app.example/");
    for (const url of ["http://app.example:8080/", "http://10.0.0.1/", "ftp://app.example/"])
      await expect(get(url, { plain: true }), url).rejects.toThrow(Refused);
  });

  it("only goes where the caller lets it, and says where it was sent", async () => {
    names["app.example"] = [["93.184.215.14"]];
    sites["https://app.example/"] = { status: 302, headers: { location: "https://login.example/?next=1" } };
    const got = await get("https://app.example/", { follow: (to) => to.host === "app.example" });
    expect(got).toMatchObject({ status: 302, location: "https://login.example/?next=1" });
    expect(reached).toHaveLength(1);
  });

  it("limits how much it reads", async () => {
    names["app.example"] = [["93.184.215.14"]];
    sites["https://app.example/"] = { body: "x".repeat(5_000) };
    await expect(get("https://app.example/", { maxBytes: 1_000 })).rejects.toThrow(/too large/);
  });
});
