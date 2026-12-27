import { readCapped } from "./read-capped.ts";

export type EntraConfig = {
  /** Palouse's own app at Microsoft. Without it, nobody can connect Entra. */
  app?: { clientId: string; clientSecret: string } | undefined;
  loginUrl?: string | undefined;
  graphUrl?: string | undefined;
};
export type EntraApp = { id: string; name: string; homepage: string | null };

/** A message that's safe to show to the person who asked. */
export class EntraError extends Error {
  readonly reason: "refused" | "not_verified" | "not_admin" | "unavailable";
  constructor(reason: EntraError["reason"], message: string) {
    super(message);
    this.reason = reason;
  }
}

const TENANT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Who can approve an app for a whole tenant: a Global Administrator or a Privileged Role Administrator. */
const CONSENT_ROLES = new Set(["62e90394-69f5-4237-9190-012177145e10", "e8611ab8-c189-46e8-94e1-60213ab1f814"]);
/** Microsoft's own tenant. Its built-in apps, such as Exchange Online, aren't ones that a company chose. */
const MICROSOFT = "f8cdef31-a31e-4b4a-93e4-5f571e91255a";
const TIMEOUT = 15_000;
/** A page of 999 apps comes to about 400 KB. */
const MAX_PAGE = 4_000_000;
const MAX_PAGES = 20;
const DOWN = "Can't read from Microsoft right now. Try again in a minute.";
const unavailable = () => new EntraError("unavailable", DOWN);
/** Busy or broken, as opposed to saying no. */
const isDown = (status: number) => status === 429 || status >= 500;
const notVerified = () => new EntraError("not_verified", "Microsoft couldn't confirm that you administer that tenant.");

export type Entra = ReturnType<typeof createEntra>;

export function createEntra(config: EntraConfig = {}) {
  const login = config.loginUrl ?? "https://login.microsoftonline.com";
  const graph = config.graphUrl ?? "https://graph.microsoft.com";

  function needApp() {
    if (!config.app) throw new EntraError("refused", "Microsoft Entra ID isn't set up on this Palouse");
    return config.app;
  }

  /** Never follows a redirect, so what's sent only reaches Microsoft. */
  async function request<T>(url: string, init: RequestInit): Promise<{ status: number; body: T | null }> {
    try {
      const res = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT) });
      const text = await readCapped(res, MAX_PAGE, unavailable);
      return { status: res.status, body: res.ok ? (JSON.parse(text) as T) : null };
    } catch {
      throw unavailable();
    }
  }
  const token = <T>(tenantId: string, fields: Record<string, string>) => {
    const { clientId, clientSecret } = needApp();
    return request<T>(`${login}/${tenantId}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...fields }),
    });
  };

  return {
    configured: !!config.app,
    isTenant: (value: string | undefined): value is string => !!value && TENANT.test(value),

    /** Where a Microsoft admin approves Palouse for their tenant. */
    consentUrl: (redirectUri: string, state: string) =>
      `${login}/organizations/adminconsent?${new URLSearchParams({ client_id: needApp().clientId, redirect_uri: redirectUri, state })}`,

    /**
     * Then they sign in to it. Microsoft names the tenant in an address that anyone could edit, so without this an
     * admin of one organization could name another company's tenant and read its apps.
     */
    signInUrl: (tenantId: string, redirectUri: string, state: string, nonce: string) =>
      `${login}/${tenantId}/oauth2/v2.0/authorize?${new URLSearchParams({
        client_id: needApp().clientId,
        response_type: "code",
        response_mode: "query",
        scope: "openid",
        redirect_uri: redirectUri,
        state,
        nonce,
      })}`,

    /**
     * Throws unless whoever signed in is an admin of that tenant. A guest or an ordinary user isn't enough. The token
     * comes straight from Microsoft over TLS, so its signature doesn't need checking (OpenID Connect Core 3.1.3.7).
     */
    async verifyAdmin(input: { tenantId: string; code: string; redirectUri: string; nonce: string }): Promise<void> {
      const { clientId } = needApp();
      if (!TENANT.test(input.tenantId)) throw notVerified();
      const { body, status } = await token<{ id_token?: unknown }>(input.tenantId, {
        grant_type: "authorization_code",
        code: input.code,
        redirect_uri: input.redirectUri,
        scope: "openid",
      });
      if (isDown(status)) throw unavailable();
      let claims: { aud?: unknown; tid?: unknown; nonce?: unknown; exp?: unknown; wids?: unknown };
      try {
        const [, payload = ""] = String(body?.id_token).split(".");
        claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) ?? {};
      } catch {
        throw notVerified();
      }
      const sameTenant = String(claims.tid).toLowerCase() === input.tenantId.toLowerCase();
      const current = typeof claims.exp === "number" && claims.exp * 1000 > Date.now();
      if (!sameTenant || !current || claims.aud !== clientId || claims.nonce !== input.nonce) throw notVerified();
      const roles = Array.isArray(claims.wids) ? claims.wids : [];
      if (!roles.some((r) => CONSENT_ROLES.has(String(r).toLowerCase()))) {
        throw new EntraError("not_admin", "Sign in as an administrator of that tenant to connect it.");
      }
    },

    /** The apps people sign in to with single sign-on. The token for reading them is used once and never stored. */
    async listApps(tenantId: string): Promise<EntraApp[]> {
      if (!TENANT.test(tenantId)) throw notVerified();
      const { body, status } = await token<{ access_token?: unknown }>(tenantId, {
        grant_type: "client_credentials",
        scope: `${graph}/.default`,
      });
      const accessToken = body?.access_token;
      if (typeof accessToken !== "string") {
        if (isDown(status)) throw unavailable();
        throw new EntraError("refused", "Microsoft turned Palouse away. Disconnect Entra ID, then connect it again.");
      }
      type Page = {
        value?: {
          id: string;
          displayName?: string | null;
          homepage?: string | null;
          appOwnerOrganizationId?: string | null;
          accountEnabled?: boolean | null;
        }[];
        "@odata.nextLink"?: string;
      };
      const apps: EntraApp[] = [];
      let url: string | undefined = `${graph}/v1.0/servicePrincipals?${new URLSearchParams({
        $filter: "tags/any(t:t eq 'WindowsAzureActiveDirectoryIntegratedApp')",
        $select: "id,displayName,homepage,appOwnerOrganizationId,accountEnabled",
        $top: "999",
      })}`;
      for (let page = 0; url && page < MAX_PAGES; page++) {
        const found: Awaited<ReturnType<typeof request<Page>>> = await request<Page>(url, {
          headers: { authorization: `Bearer ${accessToken}` },
        });
        if (found.status === 401 || found.status === 403) {
          throw new EntraError(
            "refused",
            "Microsoft won't show Palouse your apps. Disconnect Entra ID and connect again.",
          );
        }
        if (!found.body) throw unavailable();
        for (const app of found.body.value ?? []) {
          if (app.accountEnabled === false || app.appOwnerOrganizationId === MICROSOFT || !app.displayName) continue;
          apps.push({ id: app.id, name: app.displayName, homepage: app.homepage ?? null });
        }
        url = found.body["@odata.nextLink"];
        // The next page has to be Microsoft's too, because the token goes with it.
        if (url && URL.parse(url)?.origin !== new URL(graph).origin) throw unavailable();
      }
      return apps;
    },
  };
}
