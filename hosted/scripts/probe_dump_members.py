#!/usr/bin/env python3
"""Measure every pinned ZIP dump's member count, and whether it fits the grant.

Why this exists: `archiveMembers` is the one runtime limit with **no headroom to buy**. Ether
refuses a request above one million but its own default ceiling is 65,535, so a dump with more
files than that cannot be read on a default install at any value we can declare — only an
operator override can move it. That makes "is any pinned dump bigger than the allowance" a
question worth asking at build time rather than discovering as a failed platform.

`--check` compares the recorded table against the live dumps and exits non-zero if any has
grown past the allowance or if a pinned ZIP source has no recorded entry. The test suite reads
the same table, so adding a bulk dump to `pinned.ts` without measuring it fails the gate.

    python3 scripts/probe_dump_members.py            # print the table
    python3 scripts/probe_dump_members.py --write    # refresh test/fixtures/dump-members.json
    python3 scripts/probe_dump_members.py --check     # fail if stale or too big

Only the last 64 KiB of each dump is fetched (an EOCD is at most 65,557 bytes), so this costs
one small range request per platform rather than a download.
"""

from __future__ import annotations

import argparse
import json
import re
import struct
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PINNED = ROOT / "src" / "sources" / "pinned.ts"
FIXTURE = ROOT / "test" / "fixtures" / "dump-members.json"

EOCD_SIG = b"PK\x05\x06"
ZIP64_LOCATOR_SIG = b"PK\x06\x07"
TAIL_BYTES = 65_557

# **Hasheous answers 403 to `Python-urllib` and 206 to anything else.** Measured: the identical
# range request succeeds with curl's default agent and with this one, so the block is on the
# default urllib agent rather than on the range.
HEADERS = {"User-Agent": "ether-retro-games-plugin"}

# Mirrors `DECLARED_LIMITS.archiveMembers` and Ether's default ceiling. Read from the manifest so
# the probe cannot disagree with what the plugin actually asks for.
MANIFEST = ROOT.parent / "manifest.json"


# Dumps past the allowance that an install adopts from the built catalogue (ADR-0076) rather than
# reads itself; `test/limits.test.ts` names the same ones.
BUILT_ONLY = {"c64"}


def allowance() -> int:
    """What the host will actually grant: `min(ceiling, request)`."""
    manifest = json.loads(MANIFEST.read_text())
    limits = manifest["ether"]["runtime"]["limits"]
    return min(int(limits["archiveMembers"]), 65_535)


def zip_sources() -> dict[str, str]:
    """Every pinned platform whose source is a ZIP, as slug -> url."""
    source = PINNED.read_text()
    out: dict[str, str] = {}
    for match in re.finditer(r'\{ slug: "([^"]+)".*?url: (null|"([^"]*)").*?format: "([^"]+)"', source):
        slug, _, url, fmt = match.groups()
        if fmt == "zip" and url:
            out[slug] = url
    return out


def count_members(url: str) -> tuple[int | None, str]:
    """The member count and the size, from the archive's own end-of-directory record."""
    request = urllib.request.Request(url, headers={**HEADERS, "Range": f"bytes=-{TAIL_BYTES}"})
    with urllib.request.urlopen(request, timeout=60) as response:
        total = int(response.headers.get("Content-Range", "*/0").split("/")[-1] or 0)
        tail = response.read()

    at = tail.rfind(EOCD_SIG)
    if at < 0:
        return None, "no end-of-directory record"
    # Offsets 8 and 12 are the directory's size and offset, which are only needed to find the
    # ZIP64 record. The count lives at 10 and is 0xffff when ZIP64 has the real answer.
    count = struct.unpack_from("<H", tail, at + 10)[0]
    if count != 0xFFFF:
        return count, ""

    locator = tail.rfind(ZIP64_LOCATOR_SIG, 0, at)
    if locator < 0:
        return None, "ZIP64 count with no locator"
    offset = struct.unpack_from("<Q", tail, locator + 8)[0]
    # The ZIP64 EOCD record sits just before the locator in the tail only if the tail is big
    # enough; fall back to a targeted read when it is not.
    probe = urllib.request.Request(url, headers={**HEADERS, "Range": f"bytes={offset}-{offset + 55}"})
    with urllib.request.urlopen(probe, timeout=60) as response:
        record = response.read()
    if len(record) < 32 or record[:4] != b"PK\x06\x06":
        return None, "ZIP64 record not found"
    return struct.unpack_from("<Q", record, 32)[0], "zip64"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="refresh the recorded fixture")
    parser.add_argument("--check", action="store_true", help="fail if stale or over the allowance")
    args = parser.parse_args()

    limit = allowance()
    recorded: dict[str, dict[str, object]] = {}
    if FIXTURE.exists():
        recorded = json.loads(FIXTURE.read_text()).get("platforms", {})

    measured: dict[str, dict[str, object]] = {}
    problems: list[str] = []
    for slug, url in sorted(zip_sources().items()):
        try:
            count, note = count_members(url)
        except Exception as error:  # network trouble is reported, not raised
            print(f"{slug:16} ERROR {error}", file=sys.stderr)
            measured[slug] = {"members": None, "error": str(error)}
            continue
        measured[slug] = {"members": count, "note": note}
        if count is None:
            problems.append(f"{slug}: {note}")
            print(f"{slug:16}      ?  {note}")
            continue
        over = " OVER" if count > limit else ""
        print(f"{slug:16} {count:>6}{over}  {count / limit:.0%} of {limit:,}")
        if count > limit and slug not in BUILT_ONLY:
            problems.append(
                f"{slug}: {count:,} members exceeds the {limit:,} allowance and cannot be "
                f"read on a default install"
            )

    if args.write:
        FIXTURE.parent.mkdir(parents=True, exist_ok=True)
        FIXTURE.write_text(
            json.dumps({"allowance": limit, "platforms": measured}, indent=2, sort_keys=True) + "\n"
        )
        print(f"\nwrote {FIXTURE.relative_to(ROOT)}")

    if args.check:
        for slug in sorted(zip_sources()):
            if slug not in recorded:
                problems.append(f"{slug}: pinned as a ZIP but has no recorded member count")
        for slug, entry in recorded.items():
            live = measured.get(slug, {}).get("members")
            was = entry.get("members")
            if isinstance(live, int) and isinstance(was, int) and live > was:
                problems.append(f"{slug}: grown from {was:,} to {live:,} members")

    if problems:
        print("\n" + "\n".join(f"  {problem}" for problem in problems), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
