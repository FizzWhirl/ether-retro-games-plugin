// A clock for tests of code that waits. The plugin has no timer, so it waits by reading `Date.now`
// until enough has passed (`spinWait`): here every read moves the clock on by at least a millisecond,
// so a wait of three seconds is three thousand reads, and the times a test records still say three
// seconds. A script's `setTimeout` moves the clock on by its delay and fires at once.
import { afterEach, beforeEach } from "node:test";

/** Use the clock for every test of the file or `describe` it is called in. `pass` is a slow host's time. */
export function quickClock(): { pass(ms: number): void } {
  const real = { now: Date.now, setTimeout: globalThis.setTimeout };
  let ahead = 0;
  let last = 0;
  const now = (): number => (last = Math.max(last + 1, real.now() + ahead));
  const pass = (ms: number): void => {
    ahead = now() + ms - real.now();
  };
  beforeEach(() => {
    ahead = last = 0;
    Date.now = now;
    globalThis.setTimeout = ((fire: () => void, ms = 0) => {
      pass(ms);
      return real.setTimeout(fire, 0);
    }) as typeof setTimeout;
  });
  afterEach(() => {
    Date.now = real.now;
    globalThis.setTimeout = real.setTimeout;
  });
  return { pass };
}
