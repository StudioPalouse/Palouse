import { createSign } from "node:crypto";
import type { RepoCheck } from "@palouse/schemas";
import { filesToRead, type RepoFacts } from "./detect.ts";
import { readCapped } from "./read-capped.ts";

export type GitHubApp = {
  slug: string;
  clientId: string;
  clientSecret: string;
  privateKey: string;
  /** What GitHub signs its messages with. Without it, Palouse takes none. */
  webhookSecret?: string | undefined;
};
export type GitHubConfig = {
  /** Without an app, only public repositories can be read. */
  app?: GitHubApp | undefined;
  apiUrl?: string | undefined;
  rawUrl?: string | undefined;
  webUrl?: string | undefined;
};
export type RepoSummary = {
  id: string;
  fullName: string;
  description: string | null;
  private: boolean;
  archived: boolean;
};
export type Installation = { id: string; login: string; type: "User" | "Organization" };
export type RepoSnapshot = {
  repo: RepoSummary & { url: string; branch: string; commit: string };
  facts: RepoFacts;
};

/** A message that's safe to show to the person who asked. */
export class GitHubError extends Error {
  readonly reason: "not_found" | "limited" | "removed" | "unavailable";
  constructor(reason: GitHubError["reason"], message: string) {
    super(message);
    this.reason = reason;
  }
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/;
const TIMEOUT = 15_000;
/** Enough for a tree of about 50,000 files. Hosted servers are small, and several people share one. */
const MAX_JSON = 8_000_000;
/** A hundred ordinary commits come to about 0.5MB. */
const MAX_COMMITS = 3_000_000;
const MAX_TEXT = 250_000;

/** Accepts a link to a repository or one of its folders, a git address, or owner/name. */
export function parseRepo(input: string): { owner: string; repo: string; ref?: string; folder: string } | null {
  const text = input
    .trim()
    .replace(/^git@github\.com:/, "https://github.com/")
    .replace(/^(?:www\.)?github\.com\//i, "https://github.com/");
  let path = text;
  if (text.includes("://")) {
    const url = URL.parse(text);
    if (!url || !/^(www\.)?github\.com$/i.test(url.hostname)) return null;
    path = url.pathname;
  }
  let parts: string[];
  try {
    parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  const [owner = "", name = "", kind, ref, ...folder] = parts;
  const repo = name.replace(/\.git$/, "");
  if (!OWNER.test(owner) || !REPO.test(repo)) return null;
  if (ref === "." || ref === "..") return null;
  // Anything but a folder link, such as an issue, still points at the repository.
  return kind === "tree" && ref ? { owner, repo, ref, folder: folder.join("/") } : { owner, repo, folder: "" };
}

const tooLarge = () => new GitHubError("unavailable", "That repository is too large to read");

export function createGitHub(config: GitHubConfig = {}) {
  const api = config.apiUrl ?? "https://api.github.com";
  const raw = config.rawUrl ?? "https://raw.githubusercontent.com";
  const web = config.webUrl ?? "https://github.com";

  async function request(url: string, init: RequestInit & { token?: string | undefined; accept?: string } = {}) {
    const { token, accept, ...rest } = init;
    const res = await fetch(url, {
      ...rest,
      signal: rest.signal ?? AbortSignal.timeout(TIMEOUT),
      headers: {
        accept: accept ?? "application/vnd.github+json",
        "user-agent": "Palouse",
        "x-github-api-version": "2022-11-28",
        ...(rest.body ? { "content-type": "application/json" } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    }).catch(() => {
      throw new GitHubError("unavailable", "Can't reach GitHub right now. Try again in a minute.");
    });
    if (res.ok) return res;
    await res.body?.cancel();
    if (res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0")) {
      throw new GitHubError(
        "limited",
        token
          ? "GitHub is limiting requests. Try again in a few minutes."
          : "GitHub limits how many public repositories can be read without a connection. Try again in an hour, or have an admin connect GitHub.",
      );
    }
    if ([403, 404, 451].includes(res.status)) throw new GitHubError("not_found", "GitHub can't find that");
    throw new GitHubError("unavailable", `GitHub had a problem (${res.status}). Try again in a minute.`);
  }
  async function json<T>(path: string, init?: Parameters<typeof request>[1], max = MAX_JSON): Promise<T> {
    const text = await readCapped(await request(`${api}${path}`, init), max, tooLarge);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new GitHubError("unavailable", "GitHub sent something unexpected. Try again in a minute.");
    }
  }

  function needApp(): GitHubApp {
    if (!config.app) throw new GitHubError("unavailable", "GitHub isn't set up on this Palouse yet");
    return config.app;
  }
  function appToken() {
    const { clientId, privateKey } = needApp();
    const now = Math.floor(Date.now() / 1000);
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iat: now - 60, exp: now + 300, iss: clientId })}`;
    return `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(privateKey, "base64url")}`;
  }

  const READ = { contents: "read", metadata: "read" };
  /** Only for showing results on a commit. It can't read code, and nothing else can be changed with it. */
  const WRITE_CHECKS = { checks: "write", metadata: "read" };
  /** A token for one job. It lasts an hour, can only read unless that job is to show a result, and is never stored. */
  async function installationToken(
    installationId: string,
    permissions: Record<string, string> = READ,
  ): Promise<string> {
    try {
      const { token } = await json<{ token: string }>(
        `/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
        {
          method: "POST",
          token: appToken(),
          body: JSON.stringify({ permissions }),
        },
      );
      return token;
    } catch (error) {
      if (error instanceof GitHubError && error.reason === "not_found") {
        throw new GitHubError(
          "removed",
          "Palouse no longer has access to that GitHub account. Disconnect it, then connect it again.",
        );
      }
      throw error;
    }
  }

  /** With `pull`, the code of that pull request. GitHub keeps it in the repo it was sent to, also when it comes from a fork. */
  type Target = { repoId: string; branch: string; private: boolean; pull?: number | null };
  const gone = (message: string) => (error: unknown) => {
    if (error instanceof GitHubError && error.reason === "not_found") throw new GitHubError("not_found", message);
    throw error;
  };
  /** The newest commit on a branch or a pull request. The repo is found by id, so a renamed one still works. */
  async function newest(target: Target, installationId: string | null) {
    const token = installationId ? await installationToken(installationId) : undefined;
    const repo = await json<ApiRepo>(`/repositories/${encodeURIComponent(target.repoId)}`, { token }).catch(
      gone("Palouse can't see this app's repo anymore. Check that it still exists and that Palouse has access to it."),
    );
    if (repo.private && !target.private) {
      throw new GitHubError("not_found", "This repo is private now. An admin or reviewer has to link it again.");
    }
    const [owner = "", name = ""] = repo.full_name.split("/");
    if (!OWNER.test(owner) || !REPO.test(name)) throw new GitHubError("not_found", "GitHub can't find that");
    const base = `/repos/${owner}/${name}`;
    const head = await json<{ sha: string; commit: { tree: { sha: string } } }>(
      `${base}/commits/${encodeURIComponent(target.pull ? `refs/pull/${target.pull}/head` : target.branch)}`,
      { token },
    ).catch(
      gone(
        target.pull
          ? `GitHub can't find the code of pull request #${target.pull}.`
          : `There's no branch called "${target.branch.slice(0, 100)}" anymore. Link the repo again.`,
      ),
    );
    if (!/^[0-9a-f]{6,64}$/.test(head.sha)) throw new GitHubError("unavailable", "GitHub sent something unexpected.");
    return { token, base, head };
  }

  type ApiRepo = {
    id: number;
    name: string;
    full_name: string;
    description: string | null;
    homepage: string | null;
    private: boolean;
    archived: boolean;
    default_branch: string;
  };
  const summary = (r: ApiRepo): RepoSummary => ({
    id: String(r.id),
    fullName: r.full_name,
    description: r.description,
    private: r.private,
    archived: r.archived,
  });

  return {
    configured: !!config.app,

    installUrl: (state: string) =>
      `${web}/apps/${encodeURIComponent(needApp().slug)}/installations/new?${new URLSearchParams({ state })}`,
    /** For an app that's already installed, where the install page would have nothing to do. */
    authorizeUrl: (state: string) =>
      `${web}/login/oauth/authorize?${new URLSearchParams({ client_id: needApp().clientId, state })}`,
    settingsUrl: (i: Installation) =>
      `${web}/${i.type === "Organization" ? `organizations/${encodeURIComponent(i.login)}/` : ""}settings/installations/${encodeURIComponent(i.id)}`,

    /**
     * The installations this person administers. The installation id in GitHub's
     * redirect can be made up, so this is what decides who may connect what.
     */
    async administeredInstallations(code: string): Promise<Installation[]> {
      const { clientId, clientSecret } = needApp();
      const res = await request(`${web}/login/oauth/access_token`, {
        method: "POST",
        accept: "application/json",
        body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
      });
      const { access_token: token } = (await res.json()) as { access_token?: string };
      if (!token) throw new GitHubError("not_found", "GitHub didn't confirm who you are. Start again.");
      type Raw = { id: number; account: { id: number; login: string; type: string } | null };
      const me = await json<{ id: number }>("/user", { token });
      const { installations } = await json<{ installations: Raw[] }>("/user/installations?per_page=100", { token });
      const checked = await Promise.all(
        installations.map(async ({ id, account }): Promise<Installation[]> => {
          if (!account) return [];
          if (account.type === "User") {
            return account.id === me.id ? [{ id: String(id), login: account.login, type: "User" }] : [];
          }
          const membership = await json<{ state: string; role: string }>(
            `/user/memberships/orgs/${encodeURIComponent(account.login)}`,
            { token },
          ).catch((error) => {
            if (error instanceof GitHubError && error.reason === "not_found") return null;
            throw error;
          });
          return membership?.state === "active" && membership.role === "admin"
            ? [{ id: String(id), login: account.login, type: "Organization" }]
            : [];
        }),
      );
      return checked.flat();
    },

    /** Whether the account still lets Palouse in. False once it's uninstalled or paused there. */
    async canRead(installationId: string): Promise<boolean> {
      try {
        await installationToken(installationId);
        return true;
      } catch (error) {
        if (error instanceof GitHubError && error.reason === "removed") return false;
        throw error;
      }
    },

    /** What the account has approved. New permissions only count once one of its owners says yes. */
    async permissions(installationId: string): Promise<Record<string, string>> {
      const { permissions } = await json<{ permissions?: Record<string, string> }>(
        `/app/installations/${encodeURIComponent(installationId)}`,
        { token: appToken() },
      ).catch((error) => {
        if (error instanceof GitHubError && error.reason === "not_found") {
          throw new GitHubError("removed", "Palouse no longer has access to that GitHub account.");
        }
        throw error;
      });
      return permissions ?? {};
    },

    /**
     * Puts a result on a commit, or changes the one that's there. Null when Palouse isn't installed on that repo.
     * The text depends on whether the repo is private right now, because anyone can read it in a public one.
     */
    async saveCheck(
      { repoId, wasPrivate, installationId }: { repoId: string; wasPrivate: boolean; installationId: string },
      check: {
        id: string | null;
        name: string;
        commit: string;
        externalId: string;
        url: string;
        status: "in_progress" | "completed";
        conclusion?: "success" | "failure" | "action_required";
        text: (isPrivate: boolean) => { title: string; summary: string };
      },
    ): Promise<{ id: string; appId: string | null } | null> {
      try {
        const token = await installationToken(installationId, WRITE_CHECKS);
        const repo = await json<ApiRepo>(`/repositories/${encodeURIComponent(repoId)}`, { token });
        // Someone has to link it again first. Until then its name isn't known here either.
        if (repo.private && !wasPrivate) return null;
        const [owner = "", name = ""] = repo.full_name.split("/");
        if (!OWNER.test(owner) || !REPO.test(name)) return null;
        const at = `/repos/${owner}/${name}/check-runs`;
        const body = {
          name: check.name,
          details_url: check.url,
          external_id: check.externalId,
          status: check.status,
          ...(check.conclusion ? { conclusion: check.conclusion } : {}),
          output: check.text(repo.private),
        };
        type Saved = { id: number; app?: { id?: number } | null };
        const save = (path: string, method: string, about: object) =>
          json<Saved>(path, { token, method, body: JSON.stringify(about) });
        const saved = check.id
          ? await save(`${at}/${encodeURIComponent(check.id)}`, "PATCH", body)
          : await save(at, "POST", { ...body, head_sha: check.commit });
        return { id: String(saved.id), appId: saved.app?.id ? String(saved.app.id) : null };
      } catch (error) {
        if (error instanceof GitHubError && ["not_found", "removed"].includes(error.reason)) return null;
        throw error;
      }
    },

    /**
     * Whether GitHub waits for a check before a merge. Null when it can't be told: reading the older kind of branch
     * protection in full takes a permission to administer the repo, which Palouse doesn't ask for.
     */
    async requiresCheck(
      target: { repoId: string; branch: string },
      installationId: string,
      check: string,
      appId: string | null,
    ): Promise<boolean | null> {
      try {
        const token = await installationToken(installationId);
        const repo = await json<ApiRepo>(`/repositories/${encodeURIComponent(target.repoId)}`, { token });
        const [owner = "", name = ""] = repo.full_name.split("/");
        if (!OWNER.test(owner) || !REPO.test(name)) return null;
        const at = `/repos/${owner}/${name}`;
        const branch = encodeURIComponent(target.branch);
        type Rule = {
          type?: string;
          parameters?: { required_status_checks?: { context?: string; integration_id?: number | null }[] };
        };
        type Older = {
          protected?: boolean;
          protection?: { enabled?: boolean; required_status_checks?: { contexts?: string[] } };
        };
        const [rules, older] = await Promise.all([
          json<Rule[]>(`${at}/rules/branches/${branch}?per_page=100`, { token }).catch(() => null),
          json<Older>(`${at}/branches/${branch}`, { token }).catch(() => null),
        ]);
        const named = (Array.isArray(rules) ? rules : [])
          .filter((r) => r.type === "required_status_checks")
          .flatMap((r) => r.parameters?.required_status_checks ?? [])
          .some((c) => c.context === check && (!c.integration_id || !appId || String(c.integration_id) === appId));
        if (named || older?.protection?.required_status_checks?.contexts?.includes(check)) return true;
        const noneOlder = older?.protected === false || older?.protection?.enabled === false;
        return Array.isArray(rules) && noneOlder ? false : null;
      } catch {
        return null;
      }
    },

    /** A repo as it is now, by the id it keeps when it's renamed. Null when Palouse can't see it. */
    async repoById(repoId: string, installationId: string): Promise<RepoSummary | null> {
      try {
        const token = await installationToken(installationId);
        const repo = summary(await json<ApiRepo>(`/repositories/${encodeURIComponent(repoId)}`, { token }));
        const [owner = "", name = ""] = repo.fullName.split("/");
        return OWNER.test(owner) && REPO.test(name) ? repo : null;
      } catch (error) {
        if (error instanceof GitHubError && ["removed", "not_found"].includes(error.reason)) return null;
        throw error;
      }
    },

    async listRepositories(installationId: string): Promise<{ repositories: RepoSummary[]; more: boolean }> {
      const token = await installationToken(installationId);
      const repositories: RepoSummary[] = [];
      for (let page = 1; page <= 10; page++) {
        const { total_count, repositories: batch } = await json<{ total_count: number; repositories: ApiRepo[] }>(
          `/installation/repositories?per_page=100&page=${page}`,
          { token },
        );
        repositories.push(...batch.map(summary));
        if (batch.length < 100 || repositories.length >= total_count) return { repositories, more: false };
      }
      return { repositories, more: true };
    },

    /** To tell whether there's anything new, without reading the code. */
    newestCommit: async (target: Target, installationId: string | null): Promise<string> =>
      (await newest(target, installationId)).head.sha,

    /**
     * The newest code on a branch, packed by GitHub.
     * The download starts when it's asked for, and then has to be read right away or canceled.
     */
    async archive(
      target: Target & { folder: string },
      installationId: string | null,
      signal: AbortSignal,
    ): Promise<{ commit: string; files: number; download: () => Promise<ReadableStream<Uint8Array>> }> {
      const { token, base, head } = await newest(target, installationId);
      // A repo can tell git to leave files out of downloads, so count what should be there.
      const { tree, truncated } = await json<{
        tree: { path: string; type: string; mode: string }[];
        truncated?: boolean;
      }>(`${base}/git/trees/${encodeURIComponent(head.commit.tree.sha)}?recursive=1`, { token });
      if (truncated)
        throw new GitHubError("unavailable", "The repo has too many files to scan. Link one folder of it.");
      const files = tree.filter(
        (f) =>
          f.type === "blob" && f.mode.startsWith("100") && (!target.folder || f.path.startsWith(`${target.folder}/`)),
      ).length;
      const download = async () => {
        const res = await request(`${api}${base}/tarball/${head.sha}`, { token, signal });
        if (!res.body) throw new GitHubError("unavailable", "GitHub sent no code. Try again in a minute.");
        return res.body;
      };
      return { commit: head.sha, files, download };
    },

    /** What protects the code on GitHub, as far as reading the repo shows it. It never fails a scan. */
    async safeguards(target: { repoId: string; branch: string }, installationId: string | null): Promise<RepoCheck[]> {
      const unknown = (name: string, detail: string): RepoCheck => ({ name, result: "not_checked", detail });
      const history = unknown("Git history", "Palouse reads the newest version of the code, not older ones.");
      const noAccess = "GitHub didn't let Palouse see this. Check it in the repo's settings.";
      try {
        const token = installationId ? await installationToken(installationId) : undefined;
        const repo = await json<ApiRepo & { security_and_analysis?: { secret_scanning?: { status?: string } } | null }>(
          `/repositories/${encodeURIComponent(target.repoId)}`,
          { token },
        );
        const [owner = "", name = ""] = repo.full_name.split("/");
        if (!OWNER.test(owner) || !REPO.test(name)) throw new GitHubError("not_found", "GitHub can't find that");
        const at = `/repos/${owner}/${name}`;
        const branch = encodeURIComponent(target.branch);
        const [older, rules] = await Promise.all([
          json<{ protected?: boolean }>(`${at}/branches/${branch}`, { token }).catch(() => null),
          json<{ type?: string }[]>(`${at}/rules/branches/${branch}`, { token }).catch(() => null),
        ]);
        const isOn = older?.protected === true || (Array.isArray(rules) && rules.length > 0);
        const isOff = older?.protected === false && Array.isArray(rules);
        const scanning = repo.security_and_analysis?.secret_scanning?.status;
        return [
          isOn
            ? { name: "Branch protection", result: "on", detail: "GitHub has rules for the branch that was scanned." }
            : isOff
              ? {
                  name: "Branch protection",
                  result: "off",
                  detail: "Anyone who can write to the repo can change this branch without a review.",
                }
              : unknown("Branch protection", noAccess),
          scanning === "enabled"
            ? { name: "Secret scanning", result: "on", detail: "GitHub looks for leaked secrets in this repo." }
            : scanning === "disabled"
              ? {
                  name: "Secret scanning",
                  result: "off",
                  detail: "GitHub doesn't look for leaked secrets in this repo.",
                }
              : unknown("Secret scanning", noAccess),
          history,
        ];
      } catch {
        return [unknown("Branch protection", noAccess), unknown("Secret scanning", noAccess), history];
      }
    },

    /** Reads a few text files at one commit. Nothing is cloned, unpacked or run. */
    async readRepo(
      target: { owner: string; repo: string; ref?: string; folder: string },
      installationId?: string,
    ): Promise<RepoSnapshot> {
      const token = installationId ? await installationToken(installationId) : undefined;
      const repo = await json<ApiRepo>(`/repos/${target.owner}/${target.repo}`, { token }).catch((error) => {
        if (error instanceof GitHubError && error.reason === "not_found") {
          throw new GitHubError(
            "not_found",
            installationId
              ? "Palouse can't see that repository. Check the link, or give Palouse access to it on GitHub."
              : "Can't find a public repo there. For a private one, an admin has to connect GitHub first, and an admin or reviewer has to add it.",
          );
        }
        throw error;
      });
      // GitHub follows renames, so use the name it answered with.
      const [owner = "", name = ""] = repo.full_name.split("/");
      if (!OWNER.test(owner) || !REPO.test(name)) throw new GitHubError("not_found", "GitHub can't find that");
      const base = `/repos/${owner}/${name}`;
      const branch = target.ref ?? repo.default_branch;
      const query = new URLSearchParams({
        sha: branch,
        per_page: "100",
        ...(target.folder ? { path: target.folder } : {}),
      });
      type Commit = {
        sha: string;
        commit: { message: string; author: { name?: string; email?: string } | null };
        author: { login?: string } | null;
      };
      const [commits, head] = await Promise.all([
        json<Commit[]>(`${base}/commits?${query}`, { token }, MAX_COMMITS),
        json<{ sha: string; commit: { tree: { sha: string } } }>(`${base}/commits/${encodeURIComponent(branch)}`, {
          token,
        }),
      ]).catch((error) => {
        if (error instanceof GitHubError && error.reason === "not_found") {
          throw new GitHubError("not_found", `There's no branch called "${branch.slice(0, 100)}" with code in it`);
        }
        throw error;
      });
      const tree = await json<{ tree: { path: string; type: string; mode: string; size?: number }[] }>(
        `${base}/git/trees/${encodeURIComponent(head.commit.tree.sha)}?recursive=1`,
        { token },
      );
      // Ordinary files only: a symlink's content is a path, not text.
      const files = tree.tree
        .filter((f) => f.type === "blob" && f.mode.startsWith("100"))
        .map((f) => ({ path: f.path, size: f.size ?? 0 }));
      if (target.folder && !files.some((f) => f.path.startsWith(`${target.folder}/`))) {
        throw new GitHubError(
          "not_found",
          `There's no folder called "${target.folder.slice(0, 100)}" in that repository`,
        );
      }
      const contents = new Map<string, string>();
      await Promise.all(
        filesToRead(files, target.folder).map(async (path) => {
          const encoded = path.split("/").map(encodeURIComponent).join("/");
          const url = token
            ? `${api}${base}/contents/${encoded}?ref=${head.sha}`
            : `${raw}/${owner}/${name}/${head.sha}/${encoded}`;
          const res = await request(url, { token, accept: "application/vnd.github.raw+json" });
          contents.set(path, await readCapped(res, MAX_TEXT, tooLarge));
        }),
      );
      return {
        repo: { ...summary(repo), url: `${web}/${repo.full_name}`, branch, commit: head.sha },
        facts: {
          repoName: name,
          repoDescription: repo.description,
          homepage: repo.homepage,
          folder: target.folder,
          files,
          contents,
          commits: commits.map((c) => ({
            name: c.commit.author?.name ?? "",
            email: c.commit.author?.email ?? "",
            login: c.author?.login ?? null,
            message: c.commit.message.slice(0, 5_000),
          })),
        },
      };
    },
  };
}
export type GitHub = ReturnType<typeof createGitHub>;
