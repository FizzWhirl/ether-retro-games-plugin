// Merge the pull requests automation opens, once a second reader and these rules agree (ADR-0127).
//
//   node scripts/auto-merge.ts pick                      the pull request to review now, as `pr=`, `sha=`
//   node scripts/auto-merge.ts act <pr> <sha> <dir>      do what <dir>/report.md says, with <dir>/fix.patch
//   node scripts/auto-merge.ts accept <verdict-file>     take the held catalogue counts a review found right
//
// Run by `.github/workflows/auto-merge.yml` and `scripts/propose-fix.sh`, always from main: a branch cannot
// change the rules it is judged by. Without the repository variable AUTO_MERGE=on it says what it would do.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The branches this repository's own workflows and Dependabot open. */
const BRANCHES = ["client/", "ether/", "catalogue/", "drift/", "dependabot/"];
const BOTS = new Set(["app/github-actions", "app/dependabot", "github-actions[bot]", "dependabot[bot]"]);
/** The commit status that says a commit has been read, and the start of a review's own commit. */
const STATUS = "automatic review";
const FIX_TITLE = "Address the automatic review";
/** On a merged change players need now: `release-pr.ts` asks for a release at once. */
export const SOON = "release-soon";
/** Fixes a review may add before a person looks. */
const ROUNDS = 2;
/** How long a run waits for checks that are under way, and how often it looks. */
const PATIENCE_MS = 30 * 60_000;
const LOOK_MS = 60_000;
/** Changed lines past which a change is a person's to judge, the bundle aside. */
const LINES = 1_500;
/** How far a held count may have moved, as a share, for a review to accept it. */
const ACCEPT_SHARE = 0.25;

const BUNDLE = "hosted/dist/plugin.js";

/** What a review may merge a change to. Every other path is the owner's. */
const REVIEWABLE: readonly RegExp[] = [
  /^hosted\/src\/[^.][^/]*(?:\/[^.][^/]*)*\.ts$/,
  /^hosted\/test\/(?!fixtures\/upgrade\/|upgrade\.test\.ts$|auto-merge\.test\.ts$)[^.][^/]*(?:\/[^.][^/]*)*$/,
  /^hosted\/scripts\/(?:build-catalogue|catalogue-(?!guard|review)[a-z-]+|serve-fixture)\.ts$/,
  /^hosted\/dist\/plugin\.js$/,
  /^compat\/[^.][^/]*(?:\/[^.][^/]*)*$/,
  /^docs\/[^.][^/]*(?:\/[^.][^/]*)*\.md$/,
  /^(?:CHANGELOG|GLOSSARY|README)\.md$/,
  /^hosted\/README\.md$/,
  /^manifest\.json$/, // further, only the oldest Ether
  /^schemas\/plugin-manifest\.v1\.json$/,
  /^\.github\/ether-release$/,
];
/** Files that tell Claude Code what to do, wherever they are. */
const INSTRUCTIONS = /(?:^|\/)(?:CLAUDE(?:\.local)?|AGENTS)\.md$/i;

const TOOLCHAIN = /^hosted\/package(?:-lock)?\.json$/;

/** The paths of a change no review may merge, new and old names alike. */
export function ownersPaths(files: ReadonlyArray<Pick<ChangedFile, "path" | "from">>, dependabot: boolean): string[] {
  const paths = files.flatMap((file) => (file.from === undefined ? [file.path] : [file.path, file.from]));
  return paths.filter((path) => !(dependabot && TOOLCHAIN.test(path)) && (INSTRUCTIONS.test(path) || !REVIEWABLE.some((pattern) => pattern.test(path))));
}

export interface ChangedFile {
  path: string;
  /** The path it had, for a renamed file. */
  from?: string;
  additions: number;
  deletions: number;
  /** The unified diff, absent when GitHub leaves it out (binary, or too large). */
  patch?: string;
}
export interface Change {
  dependabot: boolean;
  files: readonly ChangedFile[];
  /** `manifest.json`, `package.json` and `package-lock.json`, before and after, where the change touches them. */
  json: Readonly<Record<string, { before: unknown; after: unknown } | undefined>>;
}

const lines = (patch: string, sign: string): string[] => patch.split("\n").filter((line) => line.startsWith(sign)).map((line) => line.slice(1));
const withoutVersions = (line: string): string => line.replace(/\d+(?:\.\d+)+(?:-(?:alpha|beta|rc)(?:\.\d+)*\b)?/g, "0");
const major = (range: unknown): string => /\d+/.exec(String(range))?.[0] ?? "";
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A Dependabot update is taken when it moves only development tools, within a major version, from npm. */
function toolchainReasons(json: Change["json"]): string[] {
  const reasons: string[] = [];
  const own = json["hosted/package.json"] as { before: Record<string, unknown>; after: Record<string, unknown> } | undefined;
  if (own !== undefined) {
    const { devDependencies: was = {}, ...before } = own.before as { devDependencies?: Record<string, string> };
    const { devDependencies: now = {}, ...after } = own.after as { devDependencies?: Record<string, string> };
    if (!same(before, after) || !same(Object.keys(was).sort(), Object.keys(now).sort())) reasons.push("it changes more of package.json than versions");
    for (const [name, range] of Object.entries(now)) if (major(was[name]) !== major(range)) reasons.push(`${name} moves to a new major version`);
  }
  const lock = json["hosted/package-lock.json"] as { before: Lock; after: Lock } | undefined;
  interface Lock { packages?: Record<string, { resolved?: string; hasInstallScript?: boolean }> }
  for (const [name, entry] of Object.entries(lock?.after.packages ?? {})) {
    if (entry.resolved !== undefined && !entry.resolved.startsWith("https://registry.npmjs.org/")) reasons.push(`${name} does not come from npm`);
    if (entry.hasInstallScript === true && lock?.before.packages?.[name]?.hasInstallScript !== true) reasons.push(`${name} now runs a script when installed`);
  }
  return reasons;
}

/** Why a change is the owner's to merge; none when a second reader's yes is enough. */
export function ownersReasons(change: Change): string[] {
  const reasons = new Set<string>();
  if (change.files.length === 0) reasons.add("it changes nothing");
  const owners = ownersPaths(change.files, change.dependabot);
  if (owners.length > 0) reasons.add(`it changes ${owners.slice(0, 3).join(", ")}${owners.length > 3 ? ` and ${owners.length - 3} more` : ""}`);
  if (change.dependabot) for (const why of toolchainReasons(change.json)) reasons.add(why);

  // The oldest Ether supported follows the pin (ADR-0087). The rest of the manifest is what an install grants, and the version a release.
  const manifest = change.json["manifest.json"];
  if (manifest !== undefined) {
    const { minEther: _was, ...before } = manifest.before as Record<string, unknown>;
    const { minEther: _now, ...after } = manifest.after as Record<string, unknown>;
    if (!same(before, after)) reasons.add("it changes more of manifest.json than the oldest Ether");
  }

  let size = 0;
  let tests = 0;
  for (const file of change.files) {
    if (file.path === BUNDLE || (change.dependabot && TOOLCHAIN.test(file.path))) continue;
    size += file.additions + file.deletions;
    const code = /\.(?:[cm]?[jt]s|py|sh|go|kt)$/.test(file.path);
    const moved = file.from !== undefined && file.additions + file.deletions === 0;
    if (code && file.patch === undefined && !moved) reasons.add(`its diff cannot be read (${file.path})`);
    const added = lines(file.patch ?? "", "+");
    const removed = lines(file.patch ?? "", "-");
    if (/^hosted\/test\/.*\.ts$/.test(file.path)) {
      const count = (all: string[]): number => all.filter((line) => /\b(?:it|test)\(|\bassert\b/.test(line)).length;
      tests += count(added) - count(removed);
      if (added.some((line) => /\b(?:it|test|describe)\.(?:skip|todo|only)\b|\b(?:skip|todo|only):/.test(line))) reasons.add(`it skips a test (${file.path})`);
    }
    // Its words are the owner's; the versions it names move with the pins.
    if (file.path === "README.md" && !same(added.map(withoutVersions), removed.map(withoutVersions))) reasons.add("it changes the README's words");
    if (!code) continue;
    const reach = /child_process|worker_threads|node:(?:vm|net|tls|dns|https?)\b|\beval\b|\bFunction\(|\bimport\(|\bprocess\s*(?:\.\s*env|\?|\[|;|$)/;
    const said = (line: string): boolean => /^\s*(?:\/\/|\*(?!.*\*\/)|#)/.test(line);
    // A test loads the plugin's own files so, and these rules read those too.
    const known = (line: string): string => (file.path.startsWith("hosted/test/") ? line.replace(/\bimport\("(?:\.\.\/)+src(?:\/[\w-][\w.-]*)+\.ts"\)/g, "") : line);
    if (added.some((line) => !said(line) && reach.test(known(line)))) reasons.add(`it reads the environment or runs code (${file.path})`);
    if (!file.path.startsWith("hosted/test/") && added.some((line) => !said(line) && /https?:\/\/(?!(?:127\.0\.0\.1|localhost)\b)/i.test(line))) reasons.add(`it adds an address (${file.path})`);
    if (added.some((line) => /\bINGEST_FORMAT\s*=/.test(line))) reasons.add("it changes the catalogue's format");
  }
  if (tests < 0) reasons.add("it removes tests");
  if (size > LINES) reasons.add(`it changes ${size} lines`);
  return [...reasons];
}

export type Verdict = { do: "merge" | "fix" | "owner"; why: string; urgent: boolean };

/** A review's report as a decision. One that cannot be read is the owner's. */
export function readVerdict(report: string): Verdict {
  const [first = "", second = ""] = report.replace(/`/g, "").split("\n");
  const found = /^(merge|fix|owner):\s*(\S.*)$/.exec(first.trim());
  if (found === null) return { do: "owner", why: "the review left no answer", urgent: false };
  return { do: found[1] as Verdict["do"], why: found[2]!.slice(0, 200), urgent: /^urgent:\s*yes\b/i.test(second.trim()) };
}

/** The held counts a guard's table lists: `| c64 | games | 228913 | 231487 | +2574 (1.1%) | **rise** |`. */
export function heldCounts(table: string): Array<{ slug: string; field: string; share: number; way: string }> {
  return [...table.matchAll(/^\| ([a-z0-9-]+) \| ([^|]+) \| (\d+) \| (\d+) \| [^|]* \| \*\*(drop|rise|gone)\*\* \|/gm)].map((row) => ({
    slug: row[1]!,
    field: row[2]!.trim(),
    share: Math.abs(Number(row[4]) - Number(row[3])) / Math.max(1, Number(row[3])),
    way: row[5]!,
  }));
}

/** The held counts to take, of those a review names (`c64:games, nes`), or why none is. */
export function acceptable(table: string, wanted: string): { accept: string[] } | { why: string } {
  const held = heldCounts(table);
  const accept: string[] = [];
  for (const name of wanted.split(",").map((part) => part.trim()).filter((part) => part !== "")) {
    const [slug, field] = name.split(":", 2);
    const rows = held.filter((row) => row.slug === slug && (field === undefined || row.field === field.trim()));
    if (rows.length === 0) return { why: `${name} is not held` };
    const far = rows.find((row) => row.way === "gone" || row.share > ACCEPT_SHARE);
    if (far !== undefined) return { why: `${far.slug} ${far.field} moved by ${Math.round(far.share * 100)}%, which is the owner's to accept` };
    accept.push(...rows.map((row) => `${row.slug}:${row.field}`));
  }
  return accept.length > 0 ? { accept: [...new Set(accept)] } : { why: "the review named no count" };
}

// ---------------------------------------------------------------------------------------------
// GitHub
// ---------------------------------------------------------------------------------------------

const gh = (...args: string[]): string => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 256 << 20 });
const git = (...args: string[]): string => execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 << 20 });
const repository = (): string => process.env.GITHUB_REPOSITORY!;
const api = <T>(path: string, ...args: string[]): T => JSON.parse(gh("api", `repos/${repository()}/${path}`, ...args)) as T;
const say = (text: string): void => {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`);
};
const on = (): boolean => process.env.AUTO_MERGE === "on";

interface PullRequest { number: number; headRefName: string; headRefOid: string; author: { login: string }; isCrossRepository: boolean; isDraft: boolean; mergeable: string; labels: Array<{ name: string }>; title: string }
interface Run { status: string; conclusion: string; headSha: string; headBranch: string; event: string }
const FIELDS = "number,headRefName,headRefOid,author,isCrossRepository,isDraft,mergeable,labels,title";

export const isAutomatic = (pr: Pick<PullRequest, "headRefName" | "author" | "isCrossRepository" | "labels">): boolean =>
  !pr.isCrossRepository && BOTS.has(pr.author.login) && BRANCHES.some((prefix) => pr.headRefName.startsWith(prefix)) && !pr.labels.some(({ name }) => name === "ready-for-human");

const runsOf = (workflow: string, ...args: string[]): Run[] => JSON.parse(gh("run", "list", "--workflow", workflow, "--json", "status,conclusion,headSha,headBranch,event", "--limit", "30", ...args)) as Run[];

const filesOf = (pr: number): ChangedFile[] =>
  api<Array<Array<{ filename: string; previous_filename?: string; additions: number; deletions: number; patch?: string }>>>(`pulls/${pr}/files?per_page=100`, "--paginate", "--slurp")
    .flat()
    .map((file) => ({ path: file.filename, ...(file.previous_filename === undefined ? {} : { from: file.previous_filename }), additions: file.additions, deletions: file.deletions, ...(file.patch === undefined ? {} : { patch: file.patch }) }));

/** Whether Grout, Argosy and RomM have to be run against a change. */
const needsCompat = (paths: readonly string[]): boolean => paths.some((path) => /^compat\/|^hosted\/src\/(?:romm\/|catalogue\.ts$|index-catalogue\.ts$)/.test(path));

/** Whether a workflow finished on a commit. Starts it when it never ran there. */
function finished(workflow: string, pr: PullRequest): boolean {
  const runs = runsOf(workflow, "--branch", pr.headRefName).filter((run) => run.headSha === pr.headRefOid && run.conclusion !== "action_required" && run.conclusion !== "cancelled");
  if (runs.length === 0 && on()) gh("workflow", "run", workflow, "--ref", pr.headRefName);
  return runs.length > 0 && runs.every((run) => run.status === "completed");
}

/** Workflows that push to automatic pull requests' branches, and run now. A push's or pull request's own run of compat.yml only checks. */
const writing = (): string[] =>
  ["compat.yml", "ether-watch.yml", "claude.yml", "upstream-drift.yml", "catalogue-review.yml"].filter((workflow) =>
    runsOf(workflow).some((run) => run.status !== "completed" && !(workflow === "compat.yml" && ["push", "pull_request"].includes(run.event))),
  );

/** Wait for what is under way: GitHub starts few of the scheduled runs, so the next may be hours off. */
function pick(): void {
  const until = Date.now() + PATIENCE_MS;
  let said = "";
  for (;;) {
    const waiting = look();
    if (waiting === "") return;
    if (waiting !== said) say(waiting);
    said = waiting;
    if (!on() || Date.now() >= until) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOOK_MS);
  }
}

/** Name the pull request to read now. Answers what to wait for when there is none yet, or "" when there is no more to do. */
function look(): string {
  const busy = writing();
  if (busy.length > 0) return `Waiting for ${busy.join(", ")}.`;
  const waiting: string[] = [];
  for (const pr of (JSON.parse(gh("pr", "list", "--state", "open", "--limit", "100", "--json", FIELDS)) as PullRequest[]).filter(isAutomatic)) {
    try {
      const state = readiness(pr);
      if (state === "next") return "";
      if (state === "waiting") waiting.push(`#${pr.number}`);
    } catch (error) {
      // One that cannot be readied must not keep the others waiting.
      handOver(pr, "it could not be made ready to read", String(error).slice(0, 2_000));
    }
  }
  return waiting.length === 0 ? "" : `Waiting for the checks of ${waiting.join(", ")}.`;
}

/** Ready one pull request, and name it as the one to read when there is nothing left to wait for. */
function readiness(pr: PullRequest): "next" | "waiting" | "done" {
  if ((stateOf(pr.headRefOid) ?? "pending") !== "pending") return "done";
  const files = filesOf(pr.number);
  // Never read, since a review runs what a branch holds: its own instructions, workflows or install scripts.
  const owners = ownersPaths(files, isDependabot(pr));
  if (owners.length > 0) {
    handOver(pr, `it changes ${owners.slice(0, 3).join(", ")}`);
    return "done";
  }
  const moved = refreshed(pr);
  if (moved === null) {
    handOver(pr, "it conflicts with main");
    return "done";
  }
  if (moved) {
    say(`#${pr.number}: main was merged into it, and its checks started again.`);
    return "waiting";
  }
  const ready = [finished("ci.yml", pr), !needsCompat(files.map((file) => file.path)) || finished("compat.yml", pr)];
  if (ready.includes(false)) return "waiting";
  say(`#${pr.number} (${pr.title}) is next.`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `pr=${pr.number}\nsha=${pr.headRefOid}\n`);
  return "next";
}

/** The bot that commits here, as GitHub shows its own. */
function asBot(): void {
  git("config", "user.name", "github-actions[bot]");
  git("config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com");
  // Two changes that each add a note conflict on nothing: both notes stay.
  writeFileSync(join(git("rev-parse", "--absolute-git-dir").trim(), "info/attributes"), "CHANGELOG.md merge=union\ndocs/unseen-live.md merge=union\n");
}

/** Whether main's code moved since a branch left it, or the two conflict. */
function isBehind(pr: PullRequest): boolean {
  git("fetch", "-q", "origin", "main", pr.headRefName);
  return pr.mergeable === "CONFLICTING" || git("diff", "--name-only", `${pr.headRefOid}...origin/main`, "--", "hosted", "compat", "manifest.json").trim() !== "";
}

/**
 * Bring main into a branch when main's code moved since it left, so that what was checked is what main becomes.
 * Two changes to the code always meet in the bundle: the branch's own is kept, the gate then says it is stale,
 * and the review builds it again. Answers whether the branch changed, or `null` when only a person can join them.
 */
function refreshed(pr: PullRequest): boolean | null {
  if (!isBehind(pr) || !on()) return false;
  asBot();
  git("switch", "-q", "-C", pr.headRefName, pr.headRefOid);
  try {
    git("merge", "-q", "--no-edit", "origin/main");
  } catch {
    const conflicts = git("diff", "--name-only", "--diff-filter=U").trim();
    if (conflicts !== BUNDLE) {
      git("merge", "--abort");
      git("switch", "-q", "--detach", "origin/main");
      return null;
    }
    git("checkout", "--ours", "--", BUNDLE);
    git("add", BUNDLE);
    git("commit", "-q", "--no-edit");
  }
  git("push", "-q", "origin", `HEAD:refs/heads/${pr.headRefName}`);
  gh("workflow", "run", "ci.yml", "--ref", pr.headRefName);
  git("switch", "-q", "--detach", "origin/main");
  return true;
}

/** Give a pull request to the owner: assigned, which notifies them, and never read again. */
function handOver(pr: PullRequest, why: string, report = ""): void {
  say(`#${pr.number} is the owner's: ${why}.`);
  if (!on()) return;
  gh("label", "create", "ready-for-human", "--force", "--color", "5319E7", "--description", "Requires human implementation");
  gh("pr", "edit", String(pr.number), "--add-assignee", process.env.GITHUB_REPOSITORY_OWNER!, "--add-label", "ready-for-human");
  gh("pr", "comment", String(pr.number), "--body", `**For the owner: ${why}**\n\n${report}`);
  mark(pr.headRefOid, "failure", why);
}

/** What a commit's status says of its review: `pending` when one failed and it is to be read once more. */
const stateOf = (sha: string): string | undefined => api<{ statuses: Array<{ context: string; state: string }> }>(`commits/${sha}/status`).statuses.find(({ context }) => context === STATUS)?.state;

function mark(sha: string, state: "success" | "failure" | "pending", description: string): void {
  gh("api", `repos/${repository()}/statuses/${sha}`, "-f", `state=${state}`, "-f", `context=${STATUS}`, "-f", `description=${description.slice(0, 130)}`);
}

const isDependabot = (pr: PullRequest): boolean => /dependabot/.test(pr.author.login);

const at = (ref: string, path: string): unknown => {
  try {
    return JSON.parse(git("show", `${ref}:${path}`));
  } catch {
    return {};
  }
};

function changeOf(pr: PullRequest): Change {
  const files = filesOf(pr.number);
  const base = git("merge-base", "origin/main", pr.headRefOid).trim();
  const json = Object.fromEntries(["manifest.json", "hosted/package.json", "hosted/package-lock.json"].filter((path) => files.some((file) => file.path === path)).map((path) => [path, { before: at(base, path), after: at(pr.headRefOid, path) }]));
  return { dependabot: isDependabot(pr), files, json };
}

/** Whether every check a merge needs passed on a pull request's last commit. */
function passed(pr: PullRequest, files: readonly ChangedFile[]): boolean {
  const checks = api<{ check_runs: Array<{ name: string; conclusion: string | null; app: { id: number } }> }>(`commits/${pr.headRefOid}/check-runs?per_page=100`).check_runs;
  // GitHub Actions' own `gate`, the one main requires.
  const gate = checks.filter((check) => check.name === "gate" && check.app.id === 15368);
  if (!gate.some((check) => check.conclusion === "success")) return false;
  if (checks.some((check) => check.conclusion === "failure")) return false;
  if (!needsCompat(files.map((file) => file.path))) return true;
  const compat = runsOf("compat.yml", "--branch", pr.headRefName).filter((run) => run.headSha === pr.headRefOid);
  return compat.some((run) => run.conclusion === "success");
}

function act(number: string, sha: string, dir: string): void {
  const pr = JSON.parse(gh("pr", "view", number, "--json", FIELDS)) as PullRequest;
  if (!isAutomatic(pr) || pr.headRefOid !== sha) return say(`#${number} changed since it was read; the next run reads it again.`);
  if (writing().includes("claude.yml")) return say(`#${number}: Claude Code is at work for the owner; the next run reads it again.`);
  const report = existsSync(join(dir, "report.md")) ? readFileSync(join(dir, "report.md"), "utf8") : "";
  const verdict = readVerdict(report);
  const told = report.replace(/^.*\n?(?:urgent:.*\n?)?/i, "").slice(0, 50_000);
  const comment = (heading: string): void => void gh("pr", "comment", number, "--body", `**${heading}**\n\n${told}`);
  const toOwner = (why: string): void => handOver(pr, why, told);

  if (report.trim() === "" && on() && stateOf(sha) !== "pending") {
    mark(sha, "pending", "the review did not finish; it is tried once more");
    return say(`#${number}: the review did not finish.`);
  }
  const patch = join(dir, "fix.patch");
  if (verdict.do === "fix" && existsSync(patch) && statSync(patch).size > 0) {
    const rounds = git("log", "--format=%s", `origin/main..${sha}`).split("\n").filter((title) => title.startsWith(FIX_TITLE)).length;
    if (rounds >= ROUNDS) return toOwner(`${ROUNDS} fixes did not settle it: ${verdict.why}`);
    if (!on()) return say(`Would add a fix to #${number}: ${verdict.why}.`);
    // Applied and committed, never run: this job can write.
    git("switch", "-q", "-C", pr.headRefName, sha);
    git("apply", "--index", "--binary", resolve(patch));
    const touched = git("diff", "--cached", "--name-only", "-z").split("\0").filter((path) => path !== "");
    const [barred] = ownersPaths(touched.map((path) => ({ path })), isDependabot(pr));
    if (barred !== undefined) return toOwner(`its fix changes ${barred}`);
    asBot();
    git("commit", "-q", "-m", `${FIX_TITLE}: ${verdict.why}`.slice(0, 200), "-m", "Co-Authored-By: Claude <noreply@anthropic.com>");
    git("push", "-q", "origin", `HEAD:refs/heads/${pr.headRefName}`);
    comment(`Fixed: ${verdict.why}`);
    // A push with a workflow's token starts no checks, and they start the next read.
    gh("workflow", "run", "ci.yml", "--ref", pr.headRefName);
    if (needsCompat([...touched, ...filesOf(pr.number).map((file) => file.path)])) gh("workflow", "run", "compat.yml", "--ref", pr.headRefName);
    return say(`Added a fix to #${number}: ${verdict.why}.`);
  }
  if (verdict.do !== "merge") return toOwner(verdict.why);

  const change = changeOf(pr);
  const reasons = ownersReasons(change);
  if (reasons.length > 0) return toOwner(reasons.join("; "));
  if (!passed(pr, change.files)) return toOwner("its checks do not pass");
  if (!on()) return say(`Would merge #${number}: ${verdict.why}.`);
  // Main moved under the review: the next run brings it in and reads the result.
  if (isBehind(pr)) return say(`#${number}: main moved while it was read.`);
  try {
    if (pr.isDraft) gh("pr", "ready", number);
    gh("pr", "merge", number, "--merge", "--delete-branch", "--match-head-commit", sha);
  } catch (error) {
    return toOwner(`GitHub refused the merge: ${String((error as { stderr?: string }).stderr ?? error).trim().slice(0, 200)}`);
  }
  if (verdict.urgent) {
    gh("label", "create", SOON, "--force", "--color", "D93F0B", "--description", "A release is asked for at once");
    gh("pr", "edit", number, "--add-label", SOON);
  }
  comment(`Merged automatically: ${verdict.why}`);
  say(`Merged #${number}: ${verdict.why}.`);
  // A merge with a workflow's token starts none of main's own workflows.
  const paths = change.files.map((file) => file.path);
  gh("workflow", "run", "ci.yml", "--ref", "main");
  if (needsCompat(paths) || paths.some((path) => path.startsWith("hosted/src/"))) gh("workflow", "run", "compat.yml", "--ref", "main");
  if (paths.some((path) => /^hosted\/src\/(?:sources\/|packed\.ts$|library\.ts$)|^hosted\/scripts\/(?:build-catalogue|catalogue-[^/]*|hasheous-[^/]*|software-library-scan)\.ts$/.test(path))) gh("workflow", "run", "catalogue.yml", "--ref", "main");
}

const HELD = "Catalogue: platforms held at their last build";

function accept(file: string): void {
  const wanted = /^accept:\s*(.+)$/.exec(readFileSync(file, "utf8").split("\n", 1)[0]!.replace(/`/g, "").trim())?.[1];
  if (wanted === undefined) return;
  const issues = JSON.parse(gh("issue", "list", "--state", "open", "--limit", "100", "--json", "number,title,body,author,comments")) as Array<{ number: number; title: string; body: string; author: { login: string }; comments: Array<{ body: string; author: { login: string } }> }>;
  // Anyone can open an issue with that title.
  const issue = issues.find(({ title, author }) => title === HELD && BOTS.has(author.login));
  if (issue === undefined) return say("Nothing is held any more.");
  const found = acceptable(issue.body, wanted);
  if ("why" in found) return say(`Not accepted: ${found.why}.`);
  const counts = found.accept.join(",");
  // Asked once: a platform still held after it is a person's to look at.
  if (issue.comments.some(({ body, author }) => /^(?:app\/)?github-actions(?:\[bot\])?$/.test(author.login) && body.startsWith("Accepted: "))) return say("Accepted once already, and still held.");
  if (!on()) return say(`Would accept ${counts}.`);
  gh("issue", "comment", String(issue.number), "--body", `Accepted: ${counts}. The next build publishes them.`);
  gh("workflow", "run", "catalogue.yml", "--ref", "main", "-f", `platforms=${[...new Set(found.accept.map((name) => name.split(":")[0]!))].join(" ")}`, "-f", `accept_drop=${counts}`);
  say(`Accepted ${counts}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [command, ...args] = process.argv.slice(2);
  if (command === "pick") pick();
  else if (command === "act" && args.length === 3) {
    act(args[0]!, args[1]!, args[2]!);
    // For a fix to read again, or the next pull request. With neither, that run ends in seconds.
    if (on()) gh("workflow", "run", "auto-merge.yml", "--ref", "main");
  }
  else if (command === "accept" && args.length === 1) accept(args[0]!);
  else {
    console.error("usage: node scripts/auto-merge.ts pick | act <pr> <sha> <dir> | accept <report>");
    process.exit(2);
  }
}
