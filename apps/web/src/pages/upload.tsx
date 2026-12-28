import type { App } from "@palouse/schemas";
import { Alert } from "@palouse/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api, queryClient } from "../api.ts";

const MAX = 200_000_000;
const sizeOf = (bytes: number) =>
  bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1_000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;

/** For code that isn't on GitHub, such as what an app builder lets you download. */
export function UploadCode({ app }: { app: App }) {
  const [file, setFile] = useState<File | null>(null);
  const upload = useMutation({
    mutationFn: (zip: File) => api.uploadCode(app.id, zip),
    onSuccess: () => {
      setFile(null);
      return Promise.all(
        ["apps", "scans", "notifications"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
      );
    },
  });
  const tooLarge = !!file && file.size > MAX;
  const again = app.sourceKind === "upload";
  return (
    <section className="card flex flex-col gap-3 p-5">
      <h2>{again ? "Scan a new version" : "Not on GitHub?"}</h2>
      <p className="max-w-[70ch]">
        {again
          ? "Palouse doesn't keep the code you upload, so send it again to scan it again."
          : "Upload the code as a zip, such as the one your app builder lets you download. Palouse scans it and doesn't keep it."}
      </p>
      <p className="small muted max-w-[70ch]">
        Leave out .env files. If there are any, Palouse doesn't open them and tells you which ones.
      </p>
      {upload.error && <Alert>{upload.error.message}</Alert>}
      {tooLarge && (
        <Alert>That zip is over 200 MB, which is too large to scan. Leave out folders like node_modules.</Alert>
      )}
      <p role="status" className="[overflow-wrap:anywhere] empty:hidden">
        {upload.isPending
          ? "Uploading. Keep this page open until it's done."
          : file && !tooLarge && `Ready to send ${file.name}, ${sizeOf(file.size)}.`}
      </p>
      <div className="flex flex-wrap gap-2">
        <label className="btn relative overflow-hidden focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-(--link)">
          {file ? "Choose another" : "Choose a zip"}
          <input
            type="file"
            aria-label="Zip with the app's code"
            accept=".zip,application/zip"
            className="absolute inset-0 cursor-pointer text-base opacity-0"
            disabled={upload.isPending}
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              upload.reset();
              // So that choosing the same file again counts as a change.
              e.target.value = "";
            }}
          />
        </label>
        {file && !tooLarge && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={upload.isPending}
            onClick={() => upload.mutate(file)}
          >
            Upload and scan
          </button>
        )}
      </div>
    </section>
  );
}
