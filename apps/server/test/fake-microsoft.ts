import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Stands in for Microsoft's sign-in and its list of apps, in the shapes the real ones use. In the browser tests an
 * admin there says yes to everything.
 */
export const TENANT = "11111111-2222-3333-4444-555555555555";
const GLOBAL_ADMIN = "62e90394-69f5-4237-9190-012177145e10";
const MICROSOFT = "f8cdef31-a31e-4b4a-93e4-5f571e91255a";
const APP = { clientId: "fake-entra-app", clientSecret: "fake-entra-secret" };

const PAGES = [
  [
    { id: "sp-1", displayName: "Slack SSO", homepage: "https://acme.slack.com" },
    { id: "sp-2", displayName: "Office 365 Exchange Online", appOwnerOrganizationId: MICROSOFT },
    { id: "sp-3", displayName: "Acme Timesheets", homepage: "http://intranet/timesheets" },
    { id: "sp-5", displayName: "Zoom", accountEnabled: false },
    { id: "sp-6", displayName: "Slack (sandbox)" },
  ],
  [
    { id: "sp-4", displayName: "Salesforce - Production", homepage: "https://acme.my.salesforce.com" },
    { id: "sp-7", displayName: "Load\u202e planner", homepage: "https://planner.example" },
    { id: "sp-8", displayName: "...", homepage: null },
  ],
];

export async function startFakeMicrosoft(options: { port?: number; host?: string } = {}) {
  /** What a test changes about the next answers. */
  const says: { claims: object; down: boolean; refuses: boolean; next?: string } = {
    claims: {},
    down: false,
    refuses: false,
  };
  const requests: string[] = [];
  const nonces = new Map<string, string>();

  async function answer(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    requests.push(`${req.method} ${url.pathname}`);
    const send = (status: number, body: unknown) =>
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const goBack = (query: Record<string, string>) => {
      const state = url.searchParams.get("state") ?? "";
      const location = `${url.searchParams.get("redirect_uri")}?${new URLSearchParams({ ...query, state })}`;
      res.writeHead(302, { location }).end();
    };
    if (says.down) return send(503, {});
    if (url.pathname === "/organizations/adminconsent") return goBack({ admin_consent: "True", tenant: TENANT });
    if (url.pathname === `/${TENANT}/oauth2/v2.0/authorize`) {
      const code = randomUUID();
      nonces.set(code, url.searchParams.get("nonce") ?? "");
      return goBack({ code });
    }
    if (url.pathname === `/${TENANT}/oauth2/v2.0/token`) {
      let text = "";
      for await (const chunk of req) text += chunk;
      const form = new URLSearchParams(text);
      if (says.refuses || form.get("client_secret") !== APP.clientSecret) return send(401, { error: "invalid_client" });
      if (form.get("grant_type") === "client_credentials") return send(200, { access_token: "fake-graph-token" });
      const nonce = nonces.get(form.get("code") ?? "");
      // A code works once.
      nonces.delete(form.get("code") ?? "");
      if (nonce === undefined) return send(400, { error: "invalid_grant" });
      const exp = Math.floor(Date.now() / 1000) + 600;
      const claims = { aud: APP.clientId, tid: TENANT, wids: [GLOBAL_ADMIN], nonce, exp, ...says.claims };
      return send(200, { id_token: `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s` });
    }
    if (url.pathname === "/v1.0/servicePrincipals") {
      if (req.headers.authorization !== "Bearer fake-graph-token") return send(401, {});
      const page = Number(url.searchParams.get("page") ?? 0);
      const next = says.next ?? (page + 1 < PAGES.length ? `${url.origin}${url.pathname}?page=${page + 1}` : undefined);
      return send(200, { value: PAGES[page], ...(next ? { "@odata.nextLink": next } : {}) });
    }
    return send(404, {});
  }

  const http = createServer((req, res) => {
    answer(req, res).catch((error) => {
      console.error(error);
      res.writeHead(500).end();
    });
  });
  await new Promise<void>((ready) => http.listen(options.port ?? 0, options.host ?? "127.0.0.1", ready));
  http.unref();
  const address = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  return { says, requests, config: { app: APP, loginUrl: address, graphUrl: address } };
}

if (import.meta.main) {
  await startFakeMicrosoft({ port: 8092, host: "0.0.0.0" }).then(() => setInterval(() => {}, 60_000));
}
