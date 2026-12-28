// One pull request that releases everything merged since the last version, for the owner to approve by merging
// (ADR-0127). `.github/workflows/release-pr.yml` runs it daily and tags what is merged.
//
//   node scripts/release-pr.ts            open or refresh the pull request, when one is due
//   node scripts/release-pr.ts --now      the same, due or not
//   node scripts/release-pr.ts --body     print what it would say
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { SOON } from "./auto-merge.ts";

const BRANCH = "release/next";
/** The least time between two releases, and before one the owner closed is offered again. */
const EVERY_DAYS = 7;
const DAY = 86_400_000;

/** The notes under `## [Unreleased]`, empty when there are none. */
export function unreleased(changelog: string): string {
  return (/^## \[Unreleased\][^\n]*\n([\s\S]*?)(?=^## \[)/m.exec(changelog)?.[1] ?? "").trim();
}

/** A new thing raises the minor version, anything else the patch. */
export function nextVersion(version: string, notes: string): string {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
  return /^### Added/m.test(notes) ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
}

/** The changelog with its unreleased notes under a version of their own. */
export function released(changelog: string, version: string, date: string): string {
  return changelog.replace(/^## \[Unreleased\][^\n]*\n/m, `## [Unreleased]\n\n## [${version}] - ${date}\n`);
}

/** Whether to ask the owner now: a week after the last release or refusal, or at once for an urgent fix. */
export function isDue(state: { now: number; releasedAt: number; closedAt: number; open: boolean; urgentAt: number }): boolean {
  if (state.open) return true;
  const last = Math.max(state.releasedAt, state.closedAt);
  // To the nearest day, so that a daily run does not make a week eight days.
  return Math.round((state.now - last) / DAY) >= EVERY_DAYS || state.urgentAt > last;
}

const run = (command: string, ...args: string[]): string => execFileSync(command, args, { encoding: "utf8", maxBuffer: 64 << 20 }).trim();
const list = <T>(...args: string[]): T[] => JSON.parse(run("gh", ...args)) as T[];

function main(): void {
  const root = resolve(fileURLToPath(import.meta.url), "../../..");
  process.chdir(root);
  const changelog = readFileSync("CHANGELOG.md", "utf8");
  const notes = unreleased(changelog);
  if (notes === "") return console.log("nothing a player would notice has changed since the last release");
  const manifest = readFileSync("manifest.json", "utf8");
  const version = (JSON.parse(manifest) as { version: string }).version;
  const next = nextVersion(version, notes);

  const releases = list<{ tagName: string; publishedAt: string }>("release", "list", "--limit", "50", "--json", "tagName,publishedAt").filter(({ tagName }) => /^v\d/.test(tagName));
  // A failed scheduled run is what GitHub tells the owner of, so a release that never came out must fail here.
  if (!releases.some(({ tagName }) => tagName === `v${version}`)) throw new Error(`main is at ${version}, which was never published: see the release workflow's last run`);
  const since = releases.map(({ publishedAt }) => publishedAt).reduce((a, b) => (a > b ? a : b));
  const merged = list<{ number: number; title: string; mergedAt: string; author: { login: string }; labels: Array<{ name: string }> }>("pr", "list", "--state", "merged", "--limit", "100", "--json", "number,title,mergedAt,author,labels").filter((pr) => pr.mergedAt > since);
  const own = list<{ number: number; isCrossRepository: boolean; state: string; closedAt: string | null; body: string }>("pr", "list", "--state", "all", "--head", BRANCH, "--limit", "20", "--json", "number,isCrossRepository,state,closedAt,body")
    // Anyone's fork can have a branch of this name.
    .filter((pr) => !pr.isCrossRepository);
  const open = own.find((pr) => pr.state === "OPEN");
  const time = (values: Array<string | null | undefined>): number => Math.max(0, ...values.map((value) => (value ? Date.parse(value) : 0)));
  const due = isDue({
    now: Date.now(),
    releasedAt: Date.parse(since),
    closedAt: time(own.filter((pr) => pr.state === "CLOSED").map((pr) => pr.closedAt)),
    open: open !== undefined,
    urgentAt: time(merged.filter((pr) => pr.labels.some(({ name }) => name === SOON)).map((pr) => pr.mergedAt)),
  });
  const held = list<{ number: number; title: string }>("issue", "list", "--state", "open", "--limit", "50", "--json", "number,title").filter(({ title }) => /^(?:Catalogue|Upstream drift): /.test(title));

  const body = [
    `**Merge this to publish Retro Games ${next}.** Close it to leave it for a week. Nothing else is needed.`,
    notes,
    "## Merged since the last release",
    merged.map((pr) => `- #${pr.number} ${pr.title}${/bot|^app\//.test(pr.author.login) ? " (automatic)" : ""}`).join("\n") || "- Nothing by pull request",
    ...(held.length > 0 ? ["## Still open", held.map((issue) => `- #${issue.number} ${issue.title}`).join("\n")] : []),
    "The gate, Ether's own package check and the stored upgrade fixtures run on this pull request and again before it is published. Nobody has tried this version on a running Ether.",
    "🤖 Generated with [Claude Code](https://claude.com/claude-code)",
  ].join("\n\n");
  if (process.argv.includes("--body")) return console.log(`due: ${due}\n\n${body}`);
  if (!due && !process.argv.includes("--now")) return console.log(`${next} waits: the last release or refusal is under ${EVERY_DAYS} days old and nothing merged is urgent`);

  // Each refresh starts from main, so an unchanged one is left alone and notifies nobody.
  if (open !== undefined && open.body.replace(/\r/g, "").trim() === body.trim()) return console.log(`#${open.number} is up to date`);
  const date = new Date().toISOString().slice(0, 10);
  writeFileSync("CHANGELOG.md", released(changelog, next, date));
  writeFileSync("manifest.json", manifest.replace(`"version": "${version}"`, `"version": "${next}"`));
  const status = readFileSync("docs/status.md", "utf8");
  writeFileSync("docs/status.md", status.replace(/^\*As of \d{4}-\d\d-\d\d, manifest version [\d.]+/m, `*As of ${date}, manifest version ${next}`));
  run("git", "switch", "-q", "-C", BRANCH);
  run("git", "config", "user.name", "github-actions[bot]");
  run("git", "config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com");
  run("git", "commit", "-q", "-m", `Release ${next}`, "--", "CHANGELOG.md", "manifest.json", "docs/status.md");
  run("git", "push", "-q", "--force", "origin", BRANCH);
  if (open === undefined) run("gh", "pr", "create", "--base", "main", "--head", BRANCH, "--title", `Release ${next}`, "--assignee", process.env.GITHUB_REPOSITORY_OWNER!, "--body", body);
  else run("gh", "pr", "edit", String(open.number), "--title", `Release ${next}`, "--body", body);
  // A pull request opened with a workflow's token starts no checks of its own.
  run("gh", "workflow", "run", "ci.yml", "--ref", BRANCH);
  console.log(`asked for ${next}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
