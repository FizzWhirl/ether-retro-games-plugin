// A local HTTP server that speaks the adapter, for two purposes:
//
//   1. Running `tools/grout-validation` against the hosted build without Ether
//      in the loop, so a regression in the wire shapes shows up here.
//   2. Opening a couple of routes in a browser while working on them.
//
// `--live <slug>` swaps the in-memory fixture for one **real** catalogue, ingested from the
// pinned source over the real network before the listener starts:
//
//   node src/dev-server.ts --port 8791 --live genesis
//   python3 ../scripts/validate_client.py --base http://127.0.0.1:8791
//
// The fixture is two games and no provider, so it cannot show a wire-shape defect. A real
// catalogue can: measured on `genesis`, 2,801 games, `--live` then answered 62 matches for
// "Sonic" and every `validate_client.py` check passed against it — including that paging has no
// gaps or duplicates, which a two-item fixture can never exercise.
//
// This is not the plugin's runtime. Under Ether the module's `handle()` is
// called directly and no server exists.

import { createServer } from "node:http";
import { MemoryHost } from "./testing/memory-host.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "./testing/fixture-catalogue.ts";
import { IndexCatalogue } from "./index-catalogue.ts";
import { IndexStore } from "./sources/store.ts";
import { Ingest } from "./sources/ingest.ts";
import { BlobStore } from "./sources/blob.ts";
import { guestShapedLiveHost } from "./testing/probe-host.ts";
import { configure, dispatch } from "./plugin.ts";
import { throughEther } from "./testing/ether-proxy.ts";
import { PairingDouble } from "./testing/pairing.ts";

const DEFAULT_PORT = 8787;

function port(argv: string[]): number {
  const index = argv.indexOf("--port");
  if (index >= 0) {
    const value = Number.parseInt(argv[index + 1] ?? "", 10);
    if (Number.isFinite(value)) return value;
  }
  return DEFAULT_PORT;
}

/**
 * The catalogue to serve.
 *
 * Default is the in-memory fixture, which is fast and has no network. `--live <slug>` ingests one
 * real platform through `ingest_probe`'s guest-shaped host first, so the listener answers with a
 * real catalogue: real titles, real ids, real part names. That matters because the fixture cannot
 * show a wire-shape defect — it has two games and no provider behind them.
 */
const liveSlug = argvValue("--live");

/** `--flag value`, or undefined. */
function argvValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

// `MemoryHost` emulates HTTP from a fixture, so `--live` needs the real network. `probe_host`
// exists for exactly this: real `fetch`, guest-shaped `cache`/`archive`, real KV.
const host = liveSlug !== undefined ? guestShapedLiveHost() : new MemoryHost();
if (liveSlug !== undefined) {
  const store = new IndexStore(host.kv as never, host as never);
  const step = await new Ingest({
    blobs: new BlobStore(host, "pk-ether-test-roms"),
    store,
    kv: host.kv,
  }).platform(liveSlug);
  if (step.state !== "ingested") {
    console.error(`${liveSlug} did not ingest: ${step.detail ?? "no detail"}`);
    process.exit(1);
  }
  console.log(`${liveSlug}: ${step.games} games, ${step.records} records`);
  configure({ host, catalogue: new IndexCatalogue(store) });
} else {
  // The demo games, passed explicitly. The plugin no longer falls back to them — a host with KV
  // gets the real (here, empty) index — so the dev server has to ask for them by name.
  configure({ host, catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
}

// Ether's adapter pairing, with no person in the loop: every request approved, any code accepted. A
// client signs in through the pairing routes and then holds a token, as it would against Ether.
const pairing = host instanceof MemoryHost ? host.pairing : new PairingDouble();
pairing.autoApprove = true;
pairing.acceptAnyCode = true;
host.frontend.quickConnect = { initiate: (device) => pairing.initiate(device), poll: (secret) => pairing.poll(secret) };
host.frontend.exchangeCode = (code) => pairing.exchangeCode(code);

const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    const url = req.url ?? "/";
    const proxied = throughEther(pairing, { method: req.method ?? "GET", subpath: url, headers: req.headers });
    if (proxied.refused) {
      res.writeHead(proxied.status, { "Content-Type": "text/plain" });
      res.end("unauthorized");
      return;
    }
    void dispatch({
      method: req.method ?? "GET",
      path: proxied.path,
      query: proxied.query,
      headers: proxied.headers,
      body,
    })
      .then((response) => {
        // **An object body is JSON on the wire.** Routes Ether parses — `/api/` among them, since
        // the adapter proxy writes the body verbatim — answer an object, not a string
        // (`forEther` in `plugin.ts`). Handing that object to `res.end` threw, the catch below
        // then wrote headers a second time, and the process died on its first request.
        const raw: unknown = response.body;
        const body =
          raw === undefined || typeof raw === "string" || raw instanceof Uint8Array ? raw : JSON.stringify(raw);
        res.writeHead(response.status, response.headers ?? {});
        // A HEAD reply carries headers only, exactly as a real server would.
        res.end(req.method === "HEAD" ? undefined : body);
      })
      .catch((caught: unknown) => {
        const detail = caught instanceof Error ? caught.message : String(caught);
        if (res.headersSent) {
          res.end();
          return;
        }
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail }));
      });
  });
});

const listenPort = port(process.argv.slice(2));
server.listen(listenPort, "127.0.0.1", () => {
  console.log(`adapter on http://127.0.0.1:${listenPort}`);
  console.log("routes answer below /api, as Ether strips the adapter prefix");
  console.log("sign in first: POST /api/client-tokens/exchange with any code, then send the token as Bearer");
});
