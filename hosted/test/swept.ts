// The maintenance job's sweep of bytes no record names (`intake/kept-bytes.ts`), as it runs once their grace
// is over: a test that counts durable blobs after a delete asks for it first, since a request deletes none.

import type { Host } from "../src/host.ts";
import { keptBytes } from "../src/intake/keepsakes.ts";
import { NOTE_GRACE_MS } from "../src/intake/kept-bytes.ts";

export async function swept(host: Host): Promise<void> {
  await keptBytes(host).sweep({ now: Date.now() + NOTE_GRACE_MS + 1 });
}
