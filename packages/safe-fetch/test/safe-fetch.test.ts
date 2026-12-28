import { describe, expect, it } from "vitest";
import { isPrivateAddress, safeGet } from "../src/index.ts";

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
