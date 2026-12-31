import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { AppError, withoutSecrets } from "@palouse/core";
import { type OutsideReport, ResultsError, readResults } from "@palouse/sarif";
import { outsideTool } from "@palouse/schemas";

/** The hosted server has 512 MB of memory, and reading a file takes several times its size. */
const RESULTS_UNPACKED = 30 * 1024 * 1024;
const unpack = promisify(gunzip);

/** Reads what a customer's scanner sent. The hash is of the unpacked file, because packing it twice can differ. */
export async function readSent(
  sent: Uint8Array,
  about: { tool: string; commit: string; folder: string },
): Promise<{ hash: string; report: OutsideReport }> {
  if (!sent.length) throw new AppError(400, "Send the SARIF file as the body of the request");
  let file: Uint8Array = sent;
  if (sent[0] === 0x1f && sent[1] === 0x8b) {
    file = await unpack(sent, { maxOutputLength: RESULTS_UNPACKED }).catch((error: NodeJS.ErrnoException) => {
      throw error.code === "ERR_BUFFER_TOO_LARGE"
        ? new AppError(413, "The file is over 30 MB once it's unpacked, which is too large to read")
        : new AppError(400, "The file couldn't be unpacked. Send it as it is, or packed with gzip.");
    });
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(file));
  } catch {
    throw new AppError(400, "The body isn't valid JSON. Send the SARIF file itself.");
  }
  try {
    const report = readResults(json, { ...about, tool: outsideTool(about.tool), redact: withoutSecrets });
    return { hash: createHash("sha256").update(file).digest("hex"), report };
  } catch (error) {
    if (error instanceof ResultsError) throw new AppError(400, error.message);
    throw error;
  }
}
