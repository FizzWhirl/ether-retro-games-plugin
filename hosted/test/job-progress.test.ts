// Ether fails a whole job whose progress line is over 1,024 bytes (`runActionJob`,
// `internal/plugins/action_jobs.go`) instead of truncating it, so every job reply is clamped.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { JOB_PROGRESS_BYTES, clampProgress, withJobLimits } from "../src/routes/jobs.ts";
import { json } from "../src/http.ts";
import { utf8Encode } from "../src/sources/bytes.ts";

describe("job progress lines", () => {
  it("leaves a short line alone", () => {
    assert.equal(clampProgress("3/97 platforms"), "3/97 platforms");
  });

  it("cuts a long line to the limit in bytes, not characters", () => {
    const line = "é".repeat(2000); // two bytes each
    const clamped = clampProgress(line);
    assert.ok(utf8Encode(clamped).length <= JOB_PROGRESS_BYTES, `${utf8Encode(clamped).length} bytes`);
    assert.ok(clamped.endsWith("…"));
  });

  it("never splits a surrogate pair", () => {
    const line = "a".repeat(1020) + "😀".repeat(10);
    const clamped = clampProgress(line);
    assert.ok(utf8Encode(clamped).length <= JOB_PROGRESS_BYTES);
    assert.ok(!/[\uD800-\uDBFF]…$/.test(clamped), "a lone high surrogate before the ellipsis");
  });

  it("clamps the progress of a job reply and keeps every other field", () => {
    const reply = withJobLimits(json(200, { done: false, continueInMs: 0, progress: "x".repeat(5000) }));
    const body = JSON.parse(reply.body) as { done: boolean; continueInMs: number; progress: string };
    assert.equal(body.done, false);
    assert.equal(body.continueInMs, 0);
    assert.ok(utf8Encode(body.progress).length <= JOB_PROGRESS_BYTES);
  });

  it("passes a reply without a progress line through untouched", () => {
    const reply = json(200, { done: true });
    assert.equal(withJobLimits(reply), reply);
  });
});
