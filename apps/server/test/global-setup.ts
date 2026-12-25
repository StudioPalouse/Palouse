import { randomBytes } from "node:crypto";
import { migrate } from "@palouse/db/migrate";
import postgres from "postgres";

/** A new database for every run, so tests never touch development data. */
export default async function setup() {
  const owner = process.env.TEST_DATABASE_URL ?? "postgres://palouse:palouse@localhost:5434/palouse";
  const name = `palouse_test_${randomBytes(4).toString("hex")}`;
  const admin = postgres(owner, { max: 1 });
  await admin.unsafe(`create database ${name}`);
  const ownerUrl = new URL(owner);
  ownerUrl.pathname = `/${name}`;
  const appUrl = new URL(ownerUrl);
  appUrl.username = "palouse_app";
  appUrl.password = "palouse_app";
  const staffUrl = new URL(ownerUrl);
  staffUrl.username = "palouse_staff";
  staffUrl.password = "palouse_staff";
  await migrate(ownerUrl.href, appUrl.href, staffUrl.href);
  process.env.DATABASE_URL = appUrl.href;
  process.env.TEST_STAFF_URL = staffUrl.href;
  process.env.TEST_OWNER_URL = ownerUrl.href;
  return async () => {
    await admin.unsafe(`drop database ${name} with (force)`);
    await admin.end();
  };
}
