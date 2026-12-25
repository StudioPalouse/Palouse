import { spawnSync } from "node:child_process";

/** There's no mail server here, so servers print their emails. This finds the link in the last one to an address. */
export function emailedLink(to: string, server: "server" | "admin" = "server") {
  const { stdout } = spawnSync("docker", ["logs", `palouse-e2e-${server}-1`], { encoding: "utf8" });
  return (
    stdout
      .split("[mail]")
      .filter((mail) => mail.includes(`To: ${to}`))
      .at(-1)
      ?.match(/http:\/\/\S+#\S+/)?.[0] ?? ""
  );
}
