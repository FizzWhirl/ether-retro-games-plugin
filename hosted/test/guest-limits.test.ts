// The guest's call-argument limit, and the guard that keeps us under it.
//
// QuickJS (Ether's engine, `third_party/qjs/qjs.wasm`) refuses a call with more than 65,535
// arguments: `too many arguments in function call (only 65535 allowed)`. Node has no such limit,
// so no amount of ordinary testing finds this — the failure only appears on the largest sources,
// which are the ones an operator waited longest for.
//
// It cost a real platform: `3ds` failed its entire ingest that way. The dump read 240 members a
// slice correctly for hours, then `dumpRecords` turned the assembled signatures into more than
// 65,535 records and `records.push(...converted)` threw. Because the dump cursor had just been
// cleared in the same step, every retry started again at member 0 and never got further.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { appendAll } from "../src/guest-limits.ts";

describe("appendAll", () => {
  it("appends every item in order, past the count a spread cannot reach", () => {
    const target: number[] = [0];
    const items = Array.from({ length: 70_000 }, (_, at) => at + 1);
    appendAll(target, items);
    assert.equal(target.length, 70_001);
    assert.equal(target[0], 0);
    assert.equal(target[1], 1);
    assert.equal(target[70_000], 70_000, "the last item is the last one appended");
  });

  it("accepts an empty list and a readonly source", () => {
    const target: string[] = ["a"];
    const items: readonly string[] = [];
    appendAll(target, items);
    assert.deepEqual(target, ["a"]);
  });
});

/** Every `.ts` file under `src/`, as paths relative to the package root. */
function sourceFiles(dir = "src"): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(new URL(`../${dir}/`, import.meta.url), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (entry.name.endsWith(".ts")) out.push(path);
  }
  return out;
}

/**
 * Every `...` in argument position, found by bracket, not by regex.
 *
 * Measured against the real engine (`fastschema/qjs` + Ether's `qjs.wasm`), the rule is narrower
 * than "a spread is dangerous":
 *
 * | shape                              | 70,000 elements     |
 * | ---------------------------------- | ------------------- |
 * | `f(...b)`, `f(1, ...b)`            | **error**           |
 * | `[...b]`, `[...a, ...b]`           | ok                  |
 * | `f(arr)` (one array argument)      | ok                  |
 * | `JSON.stringify(arr)`              | ok                  |
 * | `new Set(arr)`, `for (x of arr)`   | ok                  |
 * | `function f(...rest)`              | ok (a parameter)    |
 *
 * The threshold is exactly 65,535: 65,535 arguments run, 65,536 throw. So a regex for
 * `push(...` misses `json(200, ...list)` and over-reports `[...a, ...b]`, and neither is useful.
 * This walks the characters and asks what bracket encloses the `...` — `(` means argument list or
 * parameter list, `[`/`{` means a literal and is safe.
 */
function argumentSpreads(text: string): Array<{ line: number; code: string; rest: boolean }> {
  const out: Array<{ line: number; code: string; rest: boolean }> = [];
  const lines = text.split("\n");
  const stack: Array<{ bracket: string; line: number; at: number }> = [];
  let line = 1;
  let at = 0;
  while (at < text.length) {
    const ch = text[at]!;
    // Skip comments: they discuss these shapes on purpose.
    if (ch === "/" && text[at + 1] === "/") {
      while (at < text.length && text[at] !== "\n") at += 1;
      continue;
    }
    if (ch === "/" && text[at + 1] === "*") {
      at += 2;
      while (at < text.length && !(text[at] === "*" && text[at + 1] === "/")) {
        if (text[at] === "\n") line += 1;
        at += 1;
      }
      at += 2;
      continue;
    }
    if (ch === "\n") line += 1;
    else if (ch === "(" || ch === "[" || ch === "{") {
      stack.push({ bracket: ch, line, at });
    } else if (ch === ")" || ch === "]" || ch === "}") stack.pop();
    else if (text.startsWith("...", at)) {
      const open = stack[stack.length - 1];
      if (open?.bracket === "(") {
        // A rest parameter is a declaration, not a call: `function yearOf(...candidates: T)`.
        const before = text.slice(Math.max(0, open.at - 40), open.at);
        const declaration = /\b(function|constructor)\s*[\w$]*\s*$/.test(before);
        out.push({ line, code: lines[line - 1]!.trim().slice(0, 100), rest: declaration });
      }
      at += 3;
      continue;
    }
    at += 1;
  }
  return out;
}

describe("no spread is used as a call argument", () => {
  it("finds no argument-position spread anywhere in src", () => {
    const offenders: string[] = [];
    for (const path of sourceFiles()) {
      const text = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
      for (const hit of argumentSpreads(text)) {
        if (hit.rest) continue;
        offenders.push(`${path}:${hit.line}: ${hit.code}`);
      }
    }
    assert.deepEqual(
      offenders,
      [],
      "a spread becomes one call argument per element, and the guest refuses more than 65,535.\n" +
        "Measured: 65,535 runs, 65,536 throws `too many arguments in function call`.\n" +
        "Use `appendAll` from `src/guest-limits.ts`. An array literal (`[...a, ...b]`) is\n" +
        "fine and is not reported here.\n\n" +
        offenders.join("\n"),
    );
  });

  it("classifies the shapes the way the engine does", () => {
    // The scan above is only trustworthy if its two decisions are right, so pin both: the call
    // shape is an offender, the literal and the rest parameter are not.
    const dangerous = argumentSpreads("records.push(...converted);");
    assert.equal(dangerous.length, 1, "an argument-position spread must be reported");
    assert.equal(dangerous[0]!.rest, false);

    assert.deepEqual(
      argumentSpreads("const all = [...first, ...second];"),
      [],
      "an array literal is not a call",
    );
    assert.deepEqual(
      argumentSpreads("net.push(oneArray);"),
      [],
      "one array argument is one argument",
    );
    const rest = argumentSpreads("function yearOf(...candidates: string[]): number {");
    assert.equal(rest.length, 1);
    assert.equal(rest[0]!.rest, true, "a rest parameter is a declaration, not a call");
  });

  it("would have caught the exact line that broke 3ds", () => {
    // The literal from `ingest.ts`, kept verbatim: this guard exists because of that line.
    const brokeOn = "records.push(...converted);";
    assert.equal(argumentSpreads(brokeOn).length, 1);
  });

  it("keeps the one .apply bounded by its own chunk size", () => {
    // `bytes.ts` concatenates ASCII runs through `String.fromCharCode.apply`, which is the same
    // argument limit — but it slices at `RUN` first, so the count is bounded by construction and
    // the call is far faster than a per-character loop. If someone raises `RUN`, the exception
    // becomes a hole.
    const text = readFileSync(new URL("../src/sources/bytes.ts", import.meta.url), "utf8");
    const run = /const RUN = (\d+);/.exec(text);
    assert.ok(run, "the ASCII run size moved; re-check the .apply sites in bytes.ts");
    assert.ok(
      Number(run[1]) <= 65_535,
      `RUN is ${run[1]}, which is over the guest's 65,535-argument limit`,
    );
  });
});
