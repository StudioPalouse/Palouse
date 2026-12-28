import { afterEach, describe, expect, it, vi } from "vitest";
import { mailConfig, sendMail } from "../src/mail.ts";

const mail = { to: "dana@example.com", subject: "Reset", text: "https://x.example/reset-password#s3cret", html: "" };
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("account links", () => {
  it("need a mail key in production, unless printing was asked for", () => {
    expect(() => mailConfig({ NODE_ENV: "production" })).toThrow(/RESEND_API_KEY/);
    expect(() => mailConfig({ NODE_ENV: "production", PALOUSE_PRINT_EMAILS: "false" })).toThrow(/RESEND_API_KEY/);
    expect(mailConfig({ NODE_ENV: "production", PALOUSE_PRINT_EMAILS: "true" }).printEmails).toBe(true);
    expect(mailConfig({ NODE_ENV: "production", RESEND_API_KEY: "k" }).printEmails).toBe(false);
  });

  it("stay out of the log when printing is off, and when Resend refuses", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await sendMail(mail, { mailFrom: "a@b.example", printEmails: false })).toEqual({ sent: false });
    expect(log.mock.calls.join()).not.toMatch(/s3cret|dana@/);
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ message: mail.text }), { status: 422 }));
    const refused = sendMail(mail, { resendApiKey: "k", mailFrom: "a@b.example", printEmails: false });
    await expect(refused).rejects.toThrow(/^Resend refused an email with status 422$/);
  });
});

describe("the server", () => {
  it("won't use the published secret at a real address", async () => {
    vi.resetModules();
    vi.stubEnv("BETTER_AUTH_SECRET", "local-only-secret-change-me-before-sharing");
    vi.stubEnv("PALOUSE_BASE_URL", "https://palouse.example.com");
    await expect(import("../src/config.ts")).rejects.toThrow(/BETTER_AUTH_SECRET/);
  });

  it("won't start in production while it holds the owner's login", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(40));
    vi.stubEnv("RESEND_API_KEY", "k");
    vi.stubEnv("MIGRATION_DATABASE_URL", "postgres://owner@localhost/x");
    await expect(import("../src/config.ts")).rejects.toThrow(/MIGRATION_DATABASE_URL/);
    vi.resetModules();
    vi.stubEnv("MIGRATION_DATABASE_URL", "");
    await expect(import("../src/config.ts")).resolves.toBeTruthy();
  });

  it("won't start with half of the settings for Microsoft Entra", async () => {
    vi.resetModules();
    vi.stubEnv("PALOUSE_ENTRA_CLIENT_ID", "id");
    await expect(import("../src/config.ts")).rejects.toThrow(/PALOUSE_ENTRA_CLIENT_SECRET/);
    vi.resetModules();
    vi.stubEnv("PALOUSE_ENTRA_CLIENT_SECRET", "secret");
    const { config } = await import("../src/config.ts");
    expect(config.entra.app).toEqual({ clientId: "id", clientSecret: "secret" });
  });
});
