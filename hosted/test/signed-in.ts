// A request as Ether's proxy passes on a signed-in device's: with the `X-Ether-Viewer` it resolved from
// the token. Devices belong to that viewer (`intake/devices.ts`), so a test that registers or names
// a device dispatches through this; a header the test sets wins.

import { dispatch as dispatchRaw } from "../src/plugin.ts";
import type { Response } from "../src/http.ts";
import type { RawRequest } from "../src/routes/envelope.ts";
import { Viewer } from "../src/intake/viewer.ts";

/** The viewer these tests sign in as. */
export const VIEWER = "1";

/** {@link VIEWER} as the stores take it. */
export const SIGNED_IN = signedInAs(VIEWER);

/** A viewer by id, as the stores take it. */
export function signedInAs(id: string): Viewer {
  const viewer = Viewer.signedIn(id);
  if (viewer === null) throw new Error("a test viewer needs an id");
  return viewer;
}

export function dispatch(request: RawRequest): Promise<Response> {
  return dispatchRaw({ ...request, headers: { "X-Ether-Viewer": VIEWER, ...(request.headers ?? {}) } });
}
