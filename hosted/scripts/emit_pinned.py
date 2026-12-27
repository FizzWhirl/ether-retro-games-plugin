#!/usr/bin/env python3
"""Emit the hosted build's pinned source table from the repository's manifest.

The hosted plugin cannot read `dat-sources.json` at runtime: it is one module in
a sandbox. So the table is generated, and `hosted/test/pinned.test.ts` regenerates
it and fails if the two disagree. That is the same agreement the packed format
has with `scripts/probe_hosted_index.py`, for the same reason — a copy that can
drift silently is worse than no copy.

    python3 hosted/scripts/emit_pinned.py          # write
    python3 hosted/scripts/emit_pinned.py --check  # fail if stale

Only what the runtime needs is emitted: a slug, a label, a URL and a format.
URLs are resolved here rather than in the guest, so a pin bump is a diff in this
file and nothing else.

Platforms whose source is `none` are emitted with `url: null` and the reason: an
`alias` names the platform whose catalogue holds its games, and a `note` says why
there is none. There is no way to supply one.
"""

from __future__ import annotations

import json
import pathlib
import re
import sys
import urllib.parse

ROOT = pathlib.Path(__file__).resolve().parents[2]
TARGET = ROOT / "hosted" / "src" / "sources" / "pinned.ts"
RAW = "https://raw.githubusercontent.com/{repo}/{ref}/{path}"

#: Display names, keyed by slug, from `hosted/src/sources/platforms.ts`.
#:
#: That file is the platform table now — the Python one it was generated from is gone with the
#: sidecar (ADR-0009). Reading it as text rather than importing it keeps this script free of a
#: Node toolchain: the two fields wanted are on adjacent lines, and a mismatch in count is
#: caught rather than silently producing slugs where names should be.
PLATFORMS_TS = ROOT / "hosted" / "src" / "sources" / "platforms.ts"

_SLUG = re.compile(r'^\s*slug:\s*"([^"]+)",', re.M)
_NAME = re.compile(r'^\s*name:\s*"([^"]*)",', re.M)


def display_names() -> dict[str, str]:
    """slug -> display name, from the TypeScript platform table."""
    text = PLATFORMS_TS.read_text(encoding="utf-8")
    slugs = _SLUG.findall(text)
    names = _NAME.findall(text)
    if not slugs:
        raise SystemExit(f"no platform rows found in {PLATFORMS_TS}")
    if len(slugs) != len(names):
        # The regexes read the same block, so a mismatch means the row shape changed and this
        # needs updating — not that a name is missing.
        raise SystemExit(
            f"{PLATFORMS_TS}: {len(slugs)} slugs but {len(names)} names; the row shape changed"
        )
    return dict(zip(slugs, names, strict=True))


def url_for(sources: dict, spec: dict) -> str | None:
    kind = spec.get("source")
    if kind in (None, "none"):
        return None
    source = sources[kind]
    if kind == "hasheous":
        path = source["path"].replace("{dump}", urllib.parse.quote(spec["dump"]))
        return f"{source['base'].rstrip('/')}/{path}"
    if kind == "archiveorg_files":
        path = source["path"].replace("{item}", urllib.parse.quote(spec["item"]))
        return f"{source['base'].rstrip('/')}/{path}"
    path = source["path"].replace("{list}", spec.get("list", "")).replace(
        "{name}", urllib.parse.quote(spec.get("name", ""))
    )
    return RAW.format(repo=source["repo"], ref=source["ref"], path=path)


def reason_for(spec: dict) -> str:
    """Why a platform has no catalogue of its own, or "" when it has one."""
    if spec.get("source") not in (None, "none"):
        return ""
    if spec.get("alias"):
        return f"its games are listed under {spec['alias']}"
    return spec.get("note") or "no game list exists for this platform"


def format_for(spec: dict) -> str:
    """How the bytes arrive, which is what decides whether the guest can read them."""
    kind = spec.get("source")
    if kind == "hasheous":
        return "zip"
    if kind == "archiveorg_files":
        # archive.org's `<item>_files.xml`: one `<file>` per file, its digests as child elements.
        return "files"
    if kind in ("libretro_dat", "libretro_nointro", "libretro_redump"):
        # libretro publishes clrmamepro `.dat` files; MAME publishes XML.
        return "dat"
    return "xml"


#: Who names a source's records, for the merge (`hosted/src/sources/merge.ts`). A Hasheous dump names
#: each record by its own label, so it has none here.
NAMED_BY = {"libretro_nointro": "nointro", "libretro_redump": "redump", "mame": "mame", "libretro_dat": "libretro", "archiveorg_files": "tosec", "fbneo": "mame"}


def titles_for(sources: dict, spec: dict) -> dict | None:
    """The DAT naming an item's files by set name (`titles`), read as FinalBurn Neo's XML, or None."""
    titles = spec.get("titles")
    if titles is None:
        return None
    url = url_for(sources, titles)
    if url is None or spec.get("source") != "archiveorg_files":
        raise SystemExit(f"cannot read {titles} as the titles of {spec}")
    return {"url": url, "format": "xml"}


def alternates_for(sources: dict, spec: dict) -> dict | None:
    """Another archive.org item whose `<short name>.zip` files are other copies of the same sets, or None."""
    alternates = spec.get("alternates")
    if alternates is None:
        return None
    url = url_for(sources, {"source": "archiveorg_files", "item": alternates["item"]})
    return {"url": url, "prefix": alternates.get("prefix", "")}


def also_for(sources: dict, spec: dict, key: str = "also") -> list[dict]:
    """The further sources read beside a platform's own (`also`), or whose games it leaves out (`except`)."""
    out = []
    for extra in spec.get(key, []):
        url = url_for(sources, extra)
        if url is None or extra["source"] not in NAMED_BY:
            raise SystemExit(f"cannot read {extra} as a further source")
        out.append({"url": url, "format": format_for(extra), "names": NAMED_BY[extra["source"]]})
    return out


def build() -> str:
    manifest = json.loads((ROOT / "dat-sources.json").read_text())
    sources = manifest["sources"]
    names = display_names()

    rows = []
    for slug, spec in manifest["platforms"].items():
        rows.append(
            {
                "slug": slug,
                "label": names.get(slug, slug),
                "url": url_for(sources, spec),
                "format": format_for(spec) if url_for(sources, spec) else "none",
                "authority": sources[spec["source"]].get("authority", spec["source"])
                if spec.get("source") in sources
                else "",
                "license": sources[spec["source"]].get("license", "")
                if spec.get("source") in sources
                else "",
                "reason": reason_for(spec),
                # An item named by a DAT's sets is named as that DAT names them.
                "names": NAMED_BY.get((spec.get("titles") or spec).get("source", ""), ""),
                "titles": titles_for(sources, spec),
                "alternates": alternates_for(sources, spec),
                "also": also_for(sources, spec),
                "except": also_for(sources, spec, "except"),
                "prefix": spec.get("prefix", ""),
            }
        )
    rows.sort(key=lambda row: row["slug"])

    ready = sum(1 for row in rows if row["url"])
    zipped = sum(1 for row in rows if row["format"] == "zip")
    missing = sum(1 for row in rows if row["url"] is None)
    body = ",\n".join(
        "  { slug: "
        + json.dumps(row["slug"])
        + ", label: "
        + json.dumps(row["label"])
        + ", url: "
        + json.dumps(row["url"])
        + ", format: "
        + json.dumps(row["format"])
        + ", authority: "
        + json.dumps(row["authority"])
        + ", license: "
        + json.dumps(row["license"])
        + (", reason: " + json.dumps(row["reason"]) if row["reason"] else "")
        + (", names: " + json.dumps(row["names"]) if row["names"] else "")
        + (", prefix: " + json.dumps(row["prefix"]) if row["prefix"] else "")
        + (
            ", titles: { url: " + json.dumps(row["titles"]["url"]) + ", format: " + json.dumps(row["titles"]["format"]) + " }"
            if row["titles"]
            else ""
        )
        + (
            ", alternates: { url: " + json.dumps(row["alternates"]["url"]) + ", prefix: " + json.dumps(row["alternates"]["prefix"]) + " }"
            if row["alternates"]
            else ""
        )
        + (
            ", also: ["
            + ", ".join(
                "{ url: " + json.dumps(a["url"]) + ", format: " + json.dumps(a["format"]) + ", names: " + json.dumps(a["names"]) + " }"
                for a in row["also"]
            )
            + "]"
            if row["also"]
            else ""
        )
        + (
            ", except: ["
            + ", ".join(
                "{ url: " + json.dumps(a["url"]) + ", format: " + json.dumps(a["format"]) + ", names: " + json.dumps(a["names"]) + " }"
                for a in row["except"]
            )
            + "]"
            if row["except"]
            else ""
        )
        + " }"
        for row in rows
    )

    return f'''// GENERATED by hosted/scripts/emit_pinned.py from dat-sources.json. Do not edit.
//
// {len(rows)} platforms. {ready} ingest today, of which {zipped} arrive as a ZIP of
// per-game JSON that `sources/hasheous.ts` converts into records; {missing} have no
// catalogue of their own (an alias of another platform, or no game list exists).
// A pin bump regenerates this file; `hosted/test/pinned.test.ts` fails if it is
// stale, so the hosted build cannot quietly disagree with the repository about
// which sources exist or where they live.

export type SourceFormat = "xml" | "dat" | "zip" | "files" | "none";

/** Who names a source's records, best first (`sources/merge.ts`). */
export type Names = "nointro" | "redump" | "mame" | "tosec" | "libretro";

/** A further source read beside a platform's own and merged into its catalogue. */
export interface FurtherSource {{
  url: string;
  format: "xml" | "dat";
  names: Names;
}}

export interface PinnedSource {{
  slug: string;
  label: string;
  /** Resolved at emit time, so the guest never builds a URL. */
  url: string | null;
  format: SourceFormat;
  authority: string;
  license: string;
  /** Why there is no catalogue, when `url` is null. */
  reason?: string;
  /** Who names this source's records; absent for a Hasheous dump, whose records carry their label. */
  names?: Names;
  /**
   * For an archive.org file list (`files`): the folder whose files are the games, each a game of its
   * own file (`sources/item-files.ts`).
   */
  prefix?: string;
  /**
   * For an archive.org file list whose files are named by set (`<short name>.zip`): the DAT whose sets
   * name them, give each its title and parent, and say which are BIOS sets (`sources/item-files.ts`).
   */
  titles?: {{ url: string; format: "xml" }};
  /**
   * With `titles`: another archive.org item's file list, whose `<short name>.zip` under `prefix` is
   * another good copy of a set that uses a BIOS, differing only by the BIOS chips it packs.
   */
  alternates?: {{ url: string; prefix: string }};
  /** Further sources merged into the platform's catalogue, best authority first by the merge's rank. */
  also?: FurtherSource[];
  /**
   * Sources of another platform's games: a game whose file one of them lists is that platform's, and is
   * left out of this one's catalogue (MAME's Videopac list holds every Odyssey 2 and Videopac+ cart).
   */
  except?: FurtherSource[];
}}

export const PINNED_PLATFORMS: PinnedSource[] = [
{body},
];

export function bySlug(slug: string): PinnedSource | null {{
  return PINNED_PLATFORMS.find((platform) => platform.slug === slug) ?? null;
}}
'''


def main(argv: list[str]) -> int:
    text = build()
    if "--check" in argv:
        current = TARGET.read_text() if TARGET.exists() else ""
        if current != text:
            print(f"{TARGET} is stale; run python3 hosted/scripts/emit_pinned.py", file=sys.stderr)
            return 1
        print(f"{TARGET}: up to date")
        return 0
    TARGET.parent.mkdir(parents=True, exist_ok=True)
    TARGET.write_text(text)
    print(f"wrote {TARGET}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
