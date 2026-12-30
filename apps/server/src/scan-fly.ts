import { createHash, randomBytes } from "node:crypto";
import { request } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { capped, MAX_RESULT, ScanError, type Scanner } from "./scanner.ts";

/**
 * Hosted: every scan gets its own Fly machine, which is destroyed afterwards. Machines labeled
 * role=scan are cut off by a network policy, and the scanner checks that itself before it takes any
 * code. The one that downloads vulnerability data is labeled role=data. It can reach the internet and
 * never sees code. They share one volume, so only one of them runs at a time.
 */
export type FlyConfig = {
  app: string;
  /** Can only manage the scan app. */
  token: string;
  image: string;
  apiUrl?: string;
  /** Only the tests change this. */
  addressOf?: (machine: { private_ip: string }) => string;
};
type Machine = {
  id: string;
  state: string;
  created_at: string;
  private_ip: string;
  config?: { metadata?: Record<string, string> };
};
const HOUR = 3_600_000;
/** Past any scan's time limit, so whatever is left was forgotten by a server that stopped. */
const FORGOTTEN = HOUR / 2;
const BUSY = "Couldn't start a scan machine. Try again in a few minutes.";

export function flyScanner(config: FlyConfig, pause = 1_000): Scanner {
  const base = `${config.apiUrl ?? "http://_api.internal:4280"}/v1/apps/${encodeURIComponent(config.app)}`;
  const addressOf = config.addressOf ?? ((m) => `http://[${m.private_ip}]:8080`);

  async function api<T>(method: string, path: string, body?: object): Promise<T> {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: config.token.startsWith("FlyV1 ") ? config.token : `Bearer ${config.token}`,
        "content-type": "application/json",
      },
      signal: AbortSignal.timeout(70_000),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    // Fly's own words can name machines and volumes, so they stay out of what people see.
    if (!res.ok)
      throw new Error(`Fly answered ${res.status} to ${method} ${path.split("?")[0]}: ${text.slice(0, 300)}`);
    return (text ? JSON.parse(text) : null) as T;
  }
  const destroy = (id: string) => api("DELETE", `/machines/${id}?force=true`).catch(() => {});

  /** Waits for the volume to be free, clearing away machines that nobody is waiting for. */
  async function makeRoom(signal: AbortSignal) {
    for (;;) {
      const all = await api<Machine[]>("GET", "/machines");
      const ours = all.filter((m) => m.config?.metadata?.role && !["destroyed", "destroying"].includes(m.state));
      if (!ours.length) return;
      for (const m of ours) {
        if (m.state === "stopped" || Date.now() - Date.parse(m.created_at) > FORGOTTEN) await destroy(m.id);
      }
      await sleep(pause * 3, undefined, { signal });
    }
  }
  async function start(role: "scan" | "data", guest: object, extra: object, signal: AbortSignal) {
    const volumes = await api<{ id: string; name: string; state: string }[]>("GET", "/volumes");
    const volume = volumes.find((v) => v.name === "scandata" && v.state === "created");
    if (!volume) throw new Error("The scan app has no volume called scandata");
    for (let tries = 0; ; tries++) {
      await makeRoom(signal);
      try {
        return await api<Machine>("POST", "/machines", {
          region: "sjc",
          skip_service_registration: true,
          config: {
            image: config.image,
            metadata: { role },
            guest,
            mounts: [{ volume: volume.id, path: "/data" }],
            restart: { policy: "no" },
            auto_destroy: true,
            ...extra,
          },
        });
      } catch (error) {
        // The volume can take a moment to come loose from the last machine.
        if (tries >= 4) throw new ScanError(BUSY, { cause: error });
        await sleep(pause * 5, undefined, { signal });
      }
    }
  }

  async function refresh(signal: AbortSignal) {
    const machine = await start(
      "data",
      { cpu_kind: "shared", cpus: 2, memory_mb: 1024 },
      { init: { cmd: ["node", "/scanner/refresh.ts"] } },
      signal,
    );
    try {
      const deadline = Date.now() + 8 * 60_000;
      while (Date.now() < deadline) {
        const now = await api<Machine>("GET", `/machines/${machine.id}`).catch(() => null);
        if (!now || ["stopped", "destroyed", "destroying"].includes(now.state)) return;
        await sleep(pause * 2, undefined, { signal });
      }
    } finally {
      await destroy(machine.id);
    }
  }

  /** A sealed machine that's ready for code, and how old its vulnerability data is. */
  async function open(signal: AbortSignal) {
    const key = randomBytes(32).toString("hex");
    const machine = await start(
      "scan",
      { cpu_kind: "shared", cpus: 2, memory_mb: 2048 },
      { env: { SCAN_KEY_SHA256: createHash("sha256").update(key).digest("hex") } },
      signal,
    );
    const url = addressOf(machine);
    const headers = { authorization: `Bearer ${key}` };
    try {
      const deadline = Date.now() + 90_000;
      for (;;) {
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(3_000) }).catch(() => null);
        if (res?.ok) {
          const { dataAt } = (await res.json()) as { dataAt: string | null };
          return {
            id: machine.id,
            url,
            headers,
            age: dataAt ? Date.now() - Date.parse(dataAt) : Number.POSITIVE_INFINITY,
          };
        }
        // It found a way out of its own isolation, so it refuses to scan.
        if (res) throw new Error(`The scan machine refused: ${(await res.text()).slice(0, 200)}`);
        if (Date.now() > deadline) throw new ScanError(BUSY);
        await sleep(pause, undefined, { signal });
      }
    } catch (error) {
      await destroy(machine.id);
      throw error;
    }
  }

  return async ({ archive, folder, settings, signal, onStep }) => {
    let box = await open(signal);
    try {
      if (box.age > 24 * HOUR) {
        await destroy(box.id);
        onStep("updating");
        // If this fails, scan with the data there is. The scan says how old it was, or fails without any.
        await refresh(signal).catch((error) => {
          signal.throwIfAborted();
          console.error("[scan-data]", String(error));
        });
        onStep("preparing");
        box = await open(signal);
      }
      onStep("reading");
      const headers = {
        ...box.headers,
        "x-folder": encodeURIComponent(folder),
        "x-settings": Buffer.from(JSON.stringify(settings)).toString("base64url"),
      };
      return JSON.parse(await send(box.url, headers, await archive(), signal, () => onStep("checking")));
    } finally {
      await destroy(box.id);
    }
  };
}

/** Streams the code out and the answer in. A plain request, because fetch gives up on answers that take minutes. */
function send(
  url: string,
  headers: Record<string, string>,
  archive: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
  onSent: () => void,
) {
  return new Promise<string>((resolve, reject) => {
    const req = request(url, { method: "POST", headers, signal }, async (res) => {
      try {
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of res) {
          bytes += chunk.length;
          if (bytes > MAX_RESULT) throw new ScanError("The scanner found more than Palouse can read");
          chunks.push(chunk);
        }
        if (res.statusCode !== 200) throw new Error(`The scan machine answered ${res.statusCode}`);
        resolve(Buffer.concat(chunks).toString("utf8"));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
    pipeline(Readable.from(capped(archive)), req).then(onSent, reject);
  });
}
