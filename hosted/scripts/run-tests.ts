// Runs the tests: all of them, or one of several shares that take about as long as each other.
//
//   node scripts/run-tests.ts            every test file
//   node scripts/run-tests.ts 2/3        the second of three shares (ci.yml runs each on its own machine)
//   node scripts/run-tests.ts --times    time every file and write test/times.json, which the shares go by
//
// A file with no time yet counts as the middle one, so the shares always hold every file.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const HOSTED = fileURLToPath(new URL("..", import.meta.url));
const TIMES = fileURLToPath(new URL("../test/times.json", import.meta.url));

// Every test file loads the plugin's sources: kept compiled between them, that is half of the run's work.
const env = { ...process.env, NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE ?? fileURLToPath(new URL("../../.tmp/compile-cache", import.meta.url)) };

/** The files in `count` shares: the slowest first, each to the share with the least to do so far. */
export function shares(files: readonly string[], times: Readonly<Record<string, number>>, count: number): string[][] {
  const known = files.flatMap((file) => times[file] ?? []).sort((a, b) => a - b);
  const middle = known[known.length >> 1] ?? 1;
  const time = (file: string): number => times[file] ?? middle;
  const out = Array.from({ length: count }, () => ({ files: [] as string[], total: 0 }));
  for (const file of [...files].sort((a, b) => time(b) - time(a) || (a < b ? -1 : 1))) {
    const least = out.reduce((best, share) => (share.total < best.total ? share : best));
    least.files.push(file);
    least.total += time(file);
  }
  return out.map((share) => share.files);
}

export const testFiles = (): string[] =>
  readdirSync(new URL("../test", import.meta.url), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".test.ts"))
    .map((file) => `test/${file}`)
    .sort();

/** Milliseconds each file takes, three at a time as a run has them. */
async function measure(files: readonly string[]): Promise<Record<string, number>> {
  const took: Record<string, number> = {};
  const queue = [...files];
  const worker = async (): Promise<void> => {
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      const started = performance.now();
      const status = await new Promise<number | null>((resolve) => spawn(process.execPath, ["--test", file!], { cwd: HOSTED, env, stdio: "ignore" }).on("close", resolve));
      if (status !== 0) throw new Error(`${file} fails: fix it before timing the tests`);
      took[file] = Math.round(performance.now() - started);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return Object.fromEntries(files.map((file) => [file, took[file]!]));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = testFiles();
  const asked = process.argv[2];
  if (asked === "--times") {
    writeFileSync(TIMES, `${JSON.stringify(await measure(files), null, 1)}\n`);
  } else {
    const [, at, of] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(asked ?? "1/1") ?? [];
    if (at === undefined || Number(at) > Number(of)) throw new Error(`not a share: ${asked} (1/3 is the first of three)`);
    const share = shares(files, JSON.parse(readFileSync(TIMES, "utf8")) as Record<string, number>, Number(of))[Number(at) - 1]!;
    process.exitCode = spawnSync(process.execPath, ["--test", ...share], { cwd: HOSTED, env, stdio: "inherit" }).status ?? 1;
  }
}
