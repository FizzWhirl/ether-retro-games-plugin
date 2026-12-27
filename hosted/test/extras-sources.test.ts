// Minerva's extras facts, read from the shapes Minerva serves (ADR-0042).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { setListingUrl, setTorrentUrl, torrentFiles } from "../src/sources/extras-sources.ts";

const SET = "No-Intro/Unofficial - Nintendo - Nintendo 3DS (Digital) (Updates and DLC) (Decrypted)/";

function bencode(value: unknown): string {
  if (typeof value === "number") return `i${value}e`;
  if (typeof value === "string") return `${new TextEncoder().encode(value).length}:${value}`;
  if (Array.isArray(value)) return `l${value.map(bencode).join("")}e`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1));
  return `d${entries.map(([key, inner]) => bencode(key) + bencode(inner)).join("")}e`;
}

describe("a set's torrent", () => {
  it("names each file with its exact length, whatever its name holds", () => {
    const torrent = bencode({
      announce: "udp://tracker.example:1337/announce",
      info: {
        files: [
          { length: 11596627, path: ["No-Intro", SET.slice(9, -1), "Dead or Alive - Dimensions - Pack 1 (Europe) (DLC).zip"] },
          { length: 17245690, path: ["No-Intro", "Sony - PlayStation 3 (PSN) (Updates)", "Pokémon (Japan) (v1.01) (Disc) (Update).zip"] },
        ],
        name: "Minerva_Myrient",
        "piece length": 16777216,
        pieces: "x".repeat(40),
      },
    });
    assert.deepEqual(torrentFiles(new TextEncoder().encode(torrent)), [
      { path: `${SET}Dead or Alive - Dimensions - Pack 1 (Europe) (DLC).zip`, size: 11596627 },
      { path: "No-Intro/Sony - PlayStation 3 (PSN) (Updates)/Pokémon (Japan) (v1.01) (Disc) (Update).zip", size: 17245690 },
    ]);
  });

  it("is at the address Minerva gives it", () => {
    assert.equal(
      setTorrentUrl(SET),
      "https://minerva-archive.org/assets/Minerva_Myrient_v0.3/" +
        encodeURIComponent("Minerva_Myrient - No-Intro - Unofficial - Nintendo - Nintendo 3DS (Digital) (Updates and DLC) (Decrypted).torrent"),
    );
    assert.match(setListingUrl(SET), /^https:\/\/minerva-archive\.org\/browse\/No-Intro\/Unofficial%20-%20Nintendo/);
  });
});
