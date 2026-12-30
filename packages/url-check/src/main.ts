import { text } from "node:stream/consumers";
import { safeRequest } from "@palouse/safe-fetch";
import { checkUrl } from "./index.ts";

/**
 * One check, in a process of its own. The server starts it with no settings, so it has no database login and no keys
 * (see apps/server/src/check-process.ts). It gets the address on its input and answers on its output.
 */
const { url } = JSON.parse(await text(process.stdin)) as { url: string };
process.stdout.write(JSON.stringify(await checkUrl(url, { request: safeRequest })));
