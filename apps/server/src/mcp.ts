import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "@modelcontextprotocol/server";
import * as core from "@palouse/core";
import type { Organization } from "@palouse/schemas";
import { HTTPException } from "hono/http-exception";
import { agentsCanSignIn, CONNECTION, mcpAddress, READ, WRITE } from "./agent-auth.ts";
import type { Auth } from "./auth.ts";
import { SignInStep } from "./http.ts";
import { logError } from "./log.ts";
import { createTools } from "./mcp-tools.ts";

/**
 * Where agents ask Palouse questions. Every request stands on its own: it says who it's for, that's checked again, and
 * nothing is kept until the next one.
 */

type Opened = { ctx: core.Context; org: Organization; twoStep: boolean };
type Refusal = { status: number; message: string; headers?: Record<string, string> };

const refuse = ({ status, message, headers }: Refusal) =>
  Response.json({ jsonrpc: "2.0", error: { code: -32_000, message }, id: null }, { status, headers });

type Deps = {
  db: core.Context["db"];
  auth: Auth;
  config: { baseUrl: string; origins: string[] };
  /** Opens an API token, or throws what's wrong with it. */
  openToken: (token: string) => Promise<Opened>;
  /** Throws when there have been too many requests, or the person still has to set up two-step sign-in. */
  check: (opened: Opened, who: string) => Promise<void>;
  mayTell: (ctx: core.Context) => Promise<unknown>;
  onJob?: () => void;
};

export async function answerAgent(request: Request, deps: Deps): Promise<Response> {
  const { db, auth, config } = deps;
  const { baseUrl } = config;
  const serve = ({ ctx, org }: Opened, asked: Request) =>
    createMcpHandler(() => createTools(ctx, org, { baseUrl, mayTell: deps.mayTell, onJob: deps.onJob }), {
      // Nothing here changes by itself, so there's nothing to wait for on an open line.
      maxSubscriptions: 0,
      onerror: (error) => {
        // Claude Code asks for one each time it connects, so being turned down isn't a problem worth a log entry.
        if (!error.message.startsWith("subscriptions/listen refused")) logError("mcp", error);
      },
    }).fetch(asked);

  /** Sends an agent back to signing in. */
  const again = `Bearer error="invalid_token", resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp"`;
  const signedIn = agentsCanSignIn(baseUrl)
    ? requireMcpAuth(
        // Its own type doesn't know every option that Better Auth has.
        auth as unknown as Parameters<typeof requireMcpAuth>[0],
        async (asked, claims) => {
          const scopes = typeof claims.scope === "string" ? claims.scope.split(" ") : [];
          const opened = await core.openAgent(db, {
            ref: claims[CONNECTION],
            userId: String(claims.sub),
            clientId: String(claims.azp),
            canWrite: scopes.includes(WRITE),
          });
          if (!opened) {
            const message = "This agent isn't connected to Palouse anymore. Connect it again to go on.";
            return refuse({ status: 401, message, headers: { "www-authenticate": again } });
          }
          await deps.check(opened, `agent:${opened.ctx.token?.id}`);
          return serve(opened, asked);
        },
        {
          resource: mcpAddress(baseUrl),
          requiredScopes: [READ],
          // Being allowed to change things includes reading them.
          isScopeSatisfied: (needed, granted) => granted.has(needed) || (needed === READ && granted.has(WRITE)),
        },
      )
    : null;

  try {
    const origin = request.headers.get("origin");
    if (origin && !config.origins.includes(origin)) {
      return refuse({ status: 403, message: "This request came from another site" });
    }
    if (request.method !== "POST") {
      return refuse({ status: 405, message: "Send a POST", headers: { allow: "POST" } });
    }
    const [, sent = ""] = /^bearer +(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "") ?? [];
    if (sent.startsWith("palouse_") || !signedIn) {
      const opened = await deps.openToken(sent);
      const scope = opened.ctx.token?.scope;
      if (scope !== "read" && scope !== "write" && scope !== "build-context") {
        return refuse({ status: 403, message: `A token with the scope "${scope}" can't do this` });
      }
      await deps.check(opened, `token:${opened.ctx.token?.id}`);
      return await serve(opened, request);
    }
    // As the address everyone knows, whatever a proxy in front made of it.
    const { method, headers } = request;
    return await signedIn(new Request(mcpAddress(baseUrl), { method, headers, body: await request.arrayBuffer() }));
  } catch (error) {
    if (error instanceof SignInStep) return refuse({ status: 403, message: error.message });
    if (error instanceof core.AppError) return refuse(error);
    if (error instanceof HTTPException) {
      return refuse({
        status: error.status,
        message: error.message,
        ...(error.status === 401 ? { headers: { "www-authenticate": 'Bearer error="invalid_token"' } } : {}),
      });
    }
    logError("mcp", error);
    return refuse({ status: 500, message: "Something went wrong on Palouse's side. Try again." });
  }
}
