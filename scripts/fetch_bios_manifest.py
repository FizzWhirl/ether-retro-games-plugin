#!/usr/bin/env python3
"""Fetch RomM's pin on the known-BIOS manifest, and write it where the build reads it.

The hosted plugin cannot fetch this at runtime — it needs the file at build time, embedded by
`hosted/scripts/emit_bios.py` — so this refreshes the input that generator reads.

    python3 scripts/fetch_bios_manifest.py            # refresh the default
    python3 scripts/fetch_bios_manifest.py --check    # report drift, write nothing
    python3 scripts/fetch_bios_manifest.py --url <url> --out <path>

Deliberately standalone: it used to import `providers/firmware.py`, which is gone with the
Python build. Parsing and the `BIOS_CANONICAL` merge belong to `hosted/src/sources/firmware.ts`
and are applied when the plugin reads the manifest, not here — so this script's only job is to
fetch bytes and say what arrived.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import sys
import urllib.request

#: The RomM release the manifest is taken from.
MANIFEST_REF = "5.5.2"
MANIFEST_URL = (
    f"https://raw.githubusercontent.com/rommapp/romm/{MANIFEST_REF}"
    "/backend/models/fixtures/known_bios_files.json"
)

DEFAULT_OUT = "hosted/data/known_bios_files.json"

USER_AGENT = "ether-retro-games-plugin"


def fetch(url: str) -> str:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=120) as response:
        return response.read().decode("utf-8", "replace")


def describe(text: str) -> tuple[int, int]:
    """(keys, distinct platform slugs). Fails loudly if the payload is not the shape expected."""
    parsed = json.loads(text)
    if not isinstance(parsed, dict):
        raise SystemExit(f"expected a JSON object, got {type(parsed).__name__}")
    platforms = {key.split(":", 1)[0] for key in parsed if ":" in key}
    return len(parsed), len(platforms)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", default=DEFAULT_OUT, help="where to write the manifest")
    parser.add_argument("--url", default=MANIFEST_URL, help=f"source URL (default: RomM {MANIFEST_REF})")
    parser.add_argument("--check", action="store_true", help="report drift, write nothing")
    args = parser.parse_args(argv)

    print(f"fetching {args.url}")
    text = fetch(args.url)
    keys, platforms = describe(text)
    print(f"  {keys} key(s) over {platforms} platform slug(s)")

    destination = pathlib.Path(args.out)
    if args.check:
        if not destination.exists():
            print(f"  {destination} does not exist")
            return 1
        stale = destination.read_text(encoding="utf-8") != text
        print(f"  {destination} is {'STALE' if stale else 'current'}")
        return 1 if stale else 0

    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(text, encoding="utf-8")
    print(f"  written to {destination}")
    print("\nNext: python3 hosted/scripts/emit_bios.py, to embed it in the build.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
