// BIOS files, ported from `providers/firmware.py`.
//
// Two things this module refuses are the reason it exists: a BIOS served under the wrong name,
// because a wrong BIOS bricks a save or a boot rather than failing loudly; and a BIOS filed
// under the wrong platform, because that puts one system's firmware on another's list.
//
// The manifest parse, the canonicalisation and `stableId` were diffed against the Python
// implementation on 2026-11-16 and agreed.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BIOS_CANONICAL,
  FirmwareError,
  FirmwareStore,
  parseManifest,
  splitKey,
  stableId,
} from "../src/sources/firmware.ts";
import { splitExtension } from "../src/sources/names.ts";
import { BIOS_MANIFEST_JSON } from "../src/sources/bios_manifest.ts";
import { biosAvailable } from "../src/sources/bios-file.ts";

const FIXTURE = JSON.stringify({
  "3do:3do_arcade_saot.bin": { size: "524288", crc: "b832da9a", md5: "aaa", sha1: "bbb" },
  "psx:scph1001.bin": { size: "524288", sha1: "ccc" },
  "msx:shared.rom": { size: "100", sha1: "ddd" },
  "msx2:shared.rom": { size: "100", sha1: "eee" },
  "super-gb:sgb_bios.rom": { size: "256", sha1: "fff" },
  "no-colon-key": { size: "1" },
  ":nameless.bin": { size: "1" },
  "emptyslug:  ": { size: "1" },
});

function store(): FirmwareStore {
  return new FirmwareStore(parseManifest(FIXTURE));
}

describe("reading the manifest", () => {
  it("keeps only keys that name a platform and a file", () => {
    // Without the platform there is no way to answer "what does this platform need", and
    // filing it under a default would put one system's firmware on another's list.
    const manifest = parseManifest(FIXTURE);
    assert.equal(manifest.size, 4);
    assert.ok(!manifest.has("no-colon-key"));
  });

  it("files a canonicalised slug under ours, so the operator sees it where they browse", () => {
    // `super-gb` is RomM's spelling; `sgb` is ours.
    assert.ok(parseManifest(FIXTURE).has("sgb:sgb_bios.rom"));
    assert.ok(!parseManifest(FIXTURE).has("super-gb:sgb_bios.rom"));
  });

  it("merges two RomM slugs that land on one of ours", () => {
    // `msx` and `msx2` both list one shared file, and the later entry wins. Required rather
    // than convenient: `stableId` is derived from slug and name, so keeping both would
    // publish one id twice.
    const manifest = parseManifest(FIXTURE);
    assert.equal(manifest.get("msx:shared.rom")?.sha1, "eee");
  });

  it("refuses a manifest that is not JSON", () => {
    assert.throws(() => parseManifest("{not json"), FirmwareError);
  });

  it("refuses a manifest with no usable entries", () => {
    assert.throws(() => parseManifest(JSON.stringify({ "no-colon": {} })), /no <platform>:<file>/);
  });

  it("splits a key only when both halves are present", () => {
    assert.deepEqual(splitKey("psx:scph1001.bin"), { slug: "psx", name: "scph1001.bin" });
    assert.equal(splitKey("nocolon"), null);
    assert.equal(splitKey(":name.bin"), null);
    assert.equal(splitKey("slug:  "), null);
  });

  it("maps every canonical slug to a real target", () => {
    for (const [from, to] of Object.entries(BIOS_CANONICAL)) {
      assert.notEqual(from, to, "a mapping to itself is noise");
      assert.equal(typeof to, "string");
    }
  });
});

describe("the id a client remembers", () => {
  it("is derived, so a manifest refresh does not orphan it", () => {
    // Matches the Python values exactly; these ids are published, so a difference would
    // renumber every BIOS a client had already seen.
    assert.equal(stableId("psx", "scph1001.bin"), 443472683);
    assert.equal(stableId("3do", "3do_arcade_saot.bin"), 1526654887);
    assert.equal(stableId("ps2", "ps2-bios.bin"), 1825413349);
    assert.equal(stableId("gb", "gb_bios.bin"), 162085112);
  });

  it("is a positive 31-bit number", () => {
    for (const [slug, name] of [
      ["psx", "a.bin"],
      ["gb", "b.rom"],
      ["arcade", "c.zip"],
    ] as const) {
      const id = stableId(slug, name);
      assert.ok(id >= 0 && id <= 0x7fffffff, `${id} is not 31-bit positive`);
    }
  });

  it("differs between platforms for the same file name", () => {
    // The whole reason the slug is in the key.
    assert.notEqual(stableId("psx", "bios.bin"), stableId("ps2", "bios.bin"));
  });
});

describe("the firmware row", () => {
  it("carries the real RomM path, not a label", () => {
    // The client matches on the basename of this path as well as on the name.
    const s = store();
    const entry = s.forPlatform("psx")[0]!.entry;
    const payload = s.payload("psx", "scph1001.bin", entry);
    assert.equal(payload.file_path, "bios/psx/scph1001.bin");
    assert.equal(payload.file_name_no_ext, "scph1001");
    assert.equal(payload.file_extension, "bin");
    assert.equal(payload.file_size_bytes, 524288);
  });

  it("says a file is missing until it is known where to fetch it", () => {
    const s = store();
    const payload = s.payload("psx", "scph1001.bin", s.forPlatform("psx")[0]!.entry);
    assert.equal(payload.missing_from_fs, true);
    assert.equal(payload.full_path, "");
  });

  it("treats a verified manifest entry as verified, regardless of the copy", () => {
    // `is_verified` is about the *manifest*, not the operator's file.
    const s = store();
    const payload = s.payload("psx", "scph1001.bin", s.forPlatform("psx")[0]!.entry);
    assert.equal(payload.is_verified, true);
  });

  it("splits an extension only when there is one", () => {
    assert.deepEqual(splitExtension("a.bin"), { stem: "a", extension: "bin" });
    assert.deepEqual(splitExtension("noext"), { stem: "noext", extension: "" });
  });
});

describe("identifying a published id", () => {
  it("finds the row an id came from", () => {
    const s = store();
    const found = s.identify(stableId("psx", "scph1001.bin"));
    assert.equal(found?.slug, "psx");
    assert.equal(found?.name, "scph1001.bin");
  });

  it("returns null for an id nobody published", () => {
    assert.equal(store().identify(1), null);
  });
});

describe("the plugin's own BIOS entries", () => {
  // RomM's fixture lists no PC-88 file and files `o2rom.bin` under Odyssey 2 alone; QUASI88 needs the
  // first set (its core info), and O2EM opens Videopac's carts only with the second.
  const shipped = parseManifest(BIOS_MANIFEST_JSON);
  it("offer PC-88's QUASI88 set and Videopac's o2rom.bin, each a file the BIOS repository holds", () => {
    for (const key of ["pc-8000:n88.rom", "pc-8000:n88_0.rom", "pc-8000:n88knj1.rom", "videopac:o2rom.bin", "odyssey:o2rom.bin"]) {
      const entry = shipped.get(key);
      assert.ok(entry !== undefined, key);
      assert.ok(biosAvailable(entry), key);
    }
    assert.equal(shipped.get("videopac:o2rom.bin")?.sha1, shipped.get("odyssey:o2rom.bin")?.sha1);
  });
});
