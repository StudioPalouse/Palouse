import { migrate } from "@palouse/db/migrate";
import { bootstrap } from "./bootstrap.ts";
import { invitationEmail, invitationUrl, sendMail } from "./mail.ts";

const env = process.env;
const { MIGRATION_DATABASE_URL, DATABASE_URL } = env;
if (!MIGRATION_DATABASE_URL || !DATABASE_URL) throw new Error("Set MIGRATION_DATABASE_URL and DATABASE_URL");

await migrate(MIGRATION_DATABASE_URL, DATABASE_URL);
console.log("Database is up to date");

if (env.PALOUSE_ADMIN_EMAIL) {
  const first = await bootstrap(MIGRATION_DATABASE_URL, {
    organization: env.PALOUSE_ORG_NAME || "My company",
    adminEmail: env.PALOUSE_ADMIN_EMAIL,
  });
  if (first) {
    const url = invitationUrl(new URL(env.PALOUSE_BASE_URL || "http://localhost:3100").origin, first.token);
    await sendMail(invitationEmail({ to: first.email, organization: first.organization, url }), {
      resendApiKey: env.RESEND_API_KEY,
      mailFrom: env.MAIL_FROM || "Palouse <palouse@example.com>",
    });
  }
}
