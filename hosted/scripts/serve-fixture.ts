// The RomM API over plain HTTP, on a small imported and published library, for running real clients against it
// (`compat/`, `.github/workflows/clients.yml`).
//
//   node scripts/serve-fixture.ts [port]        default 8790; prints "listening on <url>" when ready
//
// What Ether does in front of the adapter is stood in for, and nothing more: a client signs in through
// the pairing routes, approved at once (`src/testing/ether-proxy.ts`), and its token's viewer is
// resolved; anything uncredentialed is 401; the request reaches `dispatch` in the shape the proxy sends,
// and a redirect to Ether's media route (`/romm/.ether-media/…`, under the adapter's mount) is answered with the game's bytes,
// a fixed pattern of the size the listing names. Everything else is the plugin's own code.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { Publisher } from "../src/intake/publish.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { Ingest } from "../src/sources/ingest.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { IndexStore } from "../src/sources/store.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { throughEther } from "../src/testing/ether-proxy.ts";

const port = Number.parseInt(process.argv[2] ?? "8790", 10);

/** One softlist entry: a cartridge with one ROM, whose hashes are derived from its name. */
function software(name: string, title: string, size: number): string {
  let hash = 0;
  for (const char of title) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const hex = hash.toString(16).padStart(8, "0");
  return `<software name="${name}"><description>${title}</description><part name="cart"><dataarea name="rom"><rom name="${name}.bin" size="${size}" crc="${hex}" sha1="${hex.repeat(5)}"/></dataarea></part></software>`;
}

/**
 * The library, imported from game lists the way an install imports its sources (only the bytes are
 * made up): two platforms, a regional pair 1G1R narrows to one, hacks, and a homebrew release. The
 * rest are one of each release Argosy's sync filters act on (`compat/argosy`, "Argosy's sync
 * filters"): a beta, a prototype, a demo, an unlicensed game, a fan translation, a region outside
 * Argosy's list, a hack whose name Argosy's own hack rule does not read as one, names its name rules
 * misread (`[HD]`, a credit, a phrase) and a bootleg.
 */
const LISTS: Record<string, string[]> = {
  atari2600: [
    software("alpha", "Alpha Quest (USA)", 4096),
    software("alphaj", "Alpha Quest (Japan)", 4096),
    software("beta", "Beta Racer (Europe)", 8192),
    software("gamma", "Gamma Puzzle (World) [h1]", 2048),
    software("epsilon", "Epsilon Run (USA) (Beta)", 4096),
    software("eta", "Eta Lander (NTSC, prototype)", 4096),
    software("theta", "Theta Drive (USA) (Kiosk)", 4096),
    software("iota", "Iota Blocks (World) (Aftermarket) (Unl)", 4096),
    software("kappa", "Kappa Saga (Japan) [T-En by Someone v1.0]", 4096),
    software("lambda", "Lambda Lines (Poland)", 4096),
    software("mu", "Mu Maze [h FLT - Group]", 4096),
    software("nu", "Nu Paint (USA) [HD]", 4096),
    software("xi", "Xi Raid (USA) (Pirate Software Ltd)", 4096),
    software("omicron", "Omicron Run (Unlimited Lives) (USA)", 4096),
    software("pi", "Pi Fighters (USA) (bootleg)", 4096),
  ],
  c16: [software("delta", "Delta Saga (Europe)", 16384), software("zeta", "Zeta Blaster (World) (Homebrew)", 8192)],
};

const network: Record<string, { bytes: Uint8Array; contentType: string }> = {};
for (const [slug, entries] of Object.entries(LISTS)) {
  const pinned = PINNED_PLATFORMS.find((platform) => platform.slug === slug)!;
  const bytes = new TextEncoder().encode(`<softwarelist name="${slug}" description="${pinned.label}">\n${entries.join("\n")}\n</softwarelist>`);
  for (const url of [pinned.url!, ...[...(pinned.also ?? []), ...(pinned.except ?? [])].map((further) => further.url)]) network[url] = { bytes, contentType: "application/xml" };
}
const host = new MemoryHost({ network });
// Hacks, demos and pirate copies listed as well as the default kinds, so a client's filters have them to act on.
host.settings.get = () => ({ listedKinds: ["hack", "demo", "pirate", "fix", "translation"] });
const store = new IndexStore(host.kv, host);
const ingest = new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv });
for (const slug of Object.keys(LISTS)) {
  const step = await ingest.platform(slug);
  if (step.state !== "ingested") throw new Error(`${slug} did not import: ${step.detail ?? step.state}`);
  await new Publisher(host, store).publish(slug);
}
configure({ host });
// No person is here to approve a device or make a code: every request is approved, any code accepted.
host.pairing.autoApprove = true;
host.pairing.acceptAnyCode = true;

/** Where the plugin is mounted, as a client is given it: `http://<host>/romm`. */
const PREFIX = "/romm";
const MEDIA = `${PREFIX}/.ether-media/`;

async function bodyOf(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function media(response: ServerResponse, url: URL): Promise<void> {
  // The item ref ends in the game's id (`pk:<plugin>:platform:game.<slug>.<id>`); the part picks its file.
  const ref = decodeURIComponent(url.pathname.slice(MEDIA.length));
  const [, slug, idText] = /game\.([^.]+)\.(\d+)$/.exec(ref) ?? [];
  const game = slug === undefined ? null : await store.gameById(slug, Number.parseInt(idText!, 10));
  if (game === null || game === undefined) {
    response.writeHead(404).end();
    return;
  }
  const file = game.parts[Number.parseInt(url.searchParams.get("part") ?? "0", 10)] ?? game.parts[0]!;
  const bytes = Buffer.alloc(file.size ?? 1024, game.id & 0xff);
  response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(bytes.length) });
  response.end(bytes);
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    if (url.pathname.startsWith(MEDIA)) return await media(response, url);
    if (!url.pathname.startsWith(PREFIX)) {
      response.writeHead(404).end();
      return;
    }
    const raw = await bodyOf(request);
    const proxied = throughEther(host.pairing, {
      method: request.method ?? "GET",
      subpath: (url.pathname.slice(PREFIX.length) || "/") + url.search,
      headers: request.headers,
    });
    if (proxied.refused) {
      response.writeHead(proxied.status, { "Content-Type": "text/plain" }).end("unauthorized");
      return;
    }
    const contentType = request.headers["content-type"];
    let parsed: unknown;
    if (raw.length > 0) {
      try {
        parsed = JSON.parse(raw.toString("utf8"));
      } catch {
        parsed = undefined;
      }
    }
    const answer = await dispatch({
      method: request.method ?? "GET",
      path: proxied.path,
      query: proxied.query,
      headers: proxied.headers,
      ...(raw.length > 0 ? { bodyBase64: raw.toString("base64"), contentType } : {}),
      ...(parsed !== undefined ? { body: parsed } : {}),
    });
    const out: Record<string, string> = { ...(answer.headers ?? {}) };
    if (out.Location?.startsWith("/")) out.Location = `http://${request.headers.host}${out.Location}`;
    if (!Object.keys(out).some((name) => name.toLowerCase() === "content-type") && answer.body !== "" && answer.blob === undefined) {
      out["Content-Type"] = "application/json";
    }
    if (answer.blob !== undefined) {
      // Ether streams a blob reply from its cache or the plugin's durable store.
      const bytes = host.cache.open(answer.blob.ref) as Uint8Array | null;
      if (bytes === null || bytes === undefined) {
        response.writeHead(502).end("blob not held");
        return;
      }
      out["Content-Length"] = String(bytes.length);
      response.writeHead(answer.status, out);
      response.end(Buffer.from(bytes));
      return;
    }
    const text = typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body);
    response.writeHead(answer.status, out);
    response.end(text);
  } catch (caught) {
    console.error(caught);
    if (!response.headersSent) response.writeHead(500, { "Content-Type": "text/plain" });
    response.end(String(caught));
  }
});

server.listen(port, "127.0.0.1", () => console.log(`listening on http://127.0.0.1:${port}${PREFIX}`));
