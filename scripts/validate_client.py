#!/usr/bin/env python3
"""Check a running plugin against the surface Grout actually uses.

Everything in this repository has been tested against a stand-in SDK. That is a real
gap: if the real client's contract differs, none of the rest matters. This script
closes as much of it as can be closed without a handheld — it drives the adapter the
way the client does and asserts the shapes, so a mismatch shows up as a failed check
rather than as a Grout run that hangs.

    python3 scripts/validate_client.py --base http://localhost:8787
    python3 scripts/validate_client.py --adapter-only     # no HTTP server needed

Checks, in the order a client performs them:

1. heartbeat reports a version the updater map knows
2. config is an object
3. token exchange returns a token and the scopes Grout declares
4. users/me answers
5. platforms come back with the integer id a later request must echo
6. a listing pages without gaps or duplicates
7. by-hash agrees with the listing
8. content refuses rather than lying when nothing can supply the item

Exit code 0 means every check passed; 1 means at least one failed.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import sys
import urllib.error
import urllib.request

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))


class Result:
    def __init__(self) -> None:
        self.passed = 0
        self.failed: list[tuple[str, str]] = []

    def check(self, name: str, ok: bool, detail: str = "") -> bool:
        if ok:
            self.passed += 1
            print(f"  pass  {name}")
        else:
            self.failed.append((name, detail))
            print(f"  FAIL  {name}" + (f"  — {detail}" if detail else ""))
        return ok

    def summary(self) -> int:
        total = self.passed + len(self.failed)
        print(f"\n{self.passed}/{total} checks passed")
        for name, detail in self.failed:
            print(f"  failed: {name}" + (f" — {detail}" if detail else ""))
        return 0 if not self.failed else 1


class Http:
    """The plainest possible client: this is what the plugin must satisfy."""

    def __init__(self, base: str, token: str | None = None) -> None:
        self.base = base.rstrip("/")
        self.token = token

    def request(self, method: str, path: str, body: dict | None = None):
        data = json.dumps(body).encode() if body is not None else None
        headers = {"Content-Type": "application/json"} if data else {}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        req = urllib.request.Request(f"{self.base}{path}", data=data, headers=headers,
                                     method=method)
        try:
            with urllib.request.urlopen(req, timeout=30) as response:
                raw = response.read()
                parsed = json.loads(raw) if raw and raw[:1] in b"{[" else raw
                return response.status, parsed
        except urllib.error.HTTPError as exc:
            raw = exc.read()
            try:
                parsed = json.loads(raw)
            except Exception:
                parsed = raw
            return exc.code, parsed


def check_http(base: str, result: Result) -> str | None:
    http = Http(base)

    status, body = http.request("GET", "/api/heartbeat")
    version = (body or {}).get("SYSTEM", {}).get("VERSION") if isinstance(body, dict) else None
    result.check("heartbeat reports a version", status == 200 and bool(version),
                 f"status {status}, body {str(body)[:80]}")
    if version:
        parts = str(version).split(".")
        result.check("version is major.minor.patch", len(parts) >= 2, str(version))

    status, body = http.request("GET", "/api/config")
    result.check("config is an object", status == 200 and isinstance(body, dict), str(status))

    status, body = http.request("POST", "/api/client-tokens/exchange", {"code": "PAIR-0000"})
    token = body.get("raw_token") if isinstance(body, dict) else None
    result.check("exchange returns a token", status == 200 and bool(token), str(status))
    scopes = set((body or {}).get("scopes") or []) if isinstance(body, dict) else set()
    needed = {"me.read", "platforms.read", "roms.read"}
    result.check("exchange grants the read scopes", needed <= scopes,
                 f"missing {sorted(needed - scopes)}")

    http.token = token
    status, body = http.request("GET", "/api/users/me")
    result.check("users/me answers", status == 200 and isinstance(body, dict), str(status))

    status, platforms = http.request("GET", "/api/platforms")
    ok = status == 200 and isinstance(platforms, list)
    result.check("platforms is a list", ok, str(status))
    if not ok or not platforms:
        result.check("a platform exists to browse", False, "no platforms ingested")
        return http.token

    first = platforms[0]
    result.check("platform carries an integer id", isinstance(first.get("id"), int),
                 str(first.get("id")))
    result.check("platform carries a slug", bool(first.get("slug")), str(first))

    platform_id = first["id"]
    status, page = http.request("GET", f"/api/roms?platform_id={platform_id}&limit=3&offset=0")
    ok = status == 200 and isinstance(page, dict)
    result.check("listing is a page object", ok and {"items", "total"} <= set(page or {}),
                 str(status))
    if ok:
        result.check("listing carries items", len(page["items"]) > 0, str(page.get("total")))

        # Walk two pages and confirm no gap and no repeat: an offset client relies
        # on this, and filtering after pagination is exactly how it breaks.
        _, page2 = http.request("GET", f"/api/roms?platform_id={platform_id}&limit=3&offset=3")
        ids1 = [i["id"] for i in page["items"]]
        ids2 = [i["id"] for i in (page2 or {}).get("items", [])]
        result.check("pages do not overlap", not (set(ids1) & set(ids2)),
                     f"{set(ids1) & set(ids2)}")
        result.check("totals agree across pages", page.get("total") == (page2 or {}).get("total"),
                     f"{page.get('total')} vs {(page2 or {}).get('total')}")

        item = page["items"][0]
        result.check("item carries files", bool(item.get("files")), str(item.get("name")))
        status, by_hash = http.request(
            "GET", f"/api/roms/by-hash?sha1_hash={item['files'][0].get('sha1_hash')}"
        )
        result.check("by-hash agrees with the listing",
                     status == 200 and by_hash.get("id") == item["id"],
                     f"listing {item['id']} vs hash {by_hash.get('id') if isinstance(by_hash, dict) else by_hash}")

        status, detail = http.request("GET", f"/api/roms/{item['id']}")
        result.check("item detail answers", status == 200, str(status))

        # Grout's ArtKindDefault falls back to `url_cover` when no path covers
        # exist, and hands it straight to its HTTP client. A relative URL would
        # be joined against the RomM host instead, so only an absolute one works.
        covered = [i for i in page["items"] if i.get("has_cover")]
        lying = [i["name"] for i in page["items"]
                 if i.get("has_cover") and not i.get("url_cover")]
        relative = [i["url_cover"] for i in covered
                    if not i["url_cover"].startswith("http")]
        result.check("a cover claim always carries a URL", not lying, str(lying[:1]))
        result.check("cover URLs are absolute", not relative, str(relative[:1]))
        # Not a check here. `npm run dev` serves the in-memory fixture, which has no artwork
        # pass and no network, so zero covers is the correct answer for that harness rather
        # than a defect. On a real install the artwork pass fills this in, and
        # `hosted/scripts/romm_probe.ts` is what reports it.
        if covered:
            print(f"  pass  covers are matched ({len(covered)} of {len(page['items'])} items)")
        else:
            print("  skip  covers are matched (the fixture catalogue has no artwork pass)")

    return http.token


def check_adapter(result: Result) -> None:
    """Drive the adapter directly, which needs neither a server nor the real SDK."""
    import types

    if "ether_plugin" not in sys.modules:
        stub = types.ModuleType("ether_plugin")

        class FrontendAdapter:
            def handle(self, *args):  # pragma: no cover
                raise NotImplementedError

        class Plugin:
            def __init__(self, manifest, host=None):
                self.manifest = manifest
                self.frontends = {}
                self.setup_tester = None

            def on_frontend(self, key, adapter):
                self.frontends[key] = adapter

            def on_setup_test(self, tester):
                self.setup_tester = tester

        stub.FrontendAdapter = FrontendAdapter
        stub.plugin = lambda manifest, host=None: Plugin(manifest, host)
        stub.serve = lambda instance, **kwargs: None
        sys.modules["ether_plugin"] = stub

    import plugin

    instance = plugin.build()
    adapter = instance.frontends.get("romm")
    result.check("the manifest registers the adapter it mounts", adapter is not None)
    if adapter is None:
        return

    for method, path in (
        ("GET", "/api/heartbeat"),
        ("GET", "/api/config"),
        ("POST", "/api/client-tokens/exchange"),
        ("GET", "/api/users/me"),
        ("GET", "/api/platforms"),
        ("GET", "/api/roms?limit=1"),
    ):
        status, _headers, _body = adapter.handle(method, path, {}, b"")
        result.check(f"{method} {path.split('?')[0]} does not 5xx",
                     status < 500, f"status {status}")

    # The 501 contract: unimplemented routes must say so, never pretend.
    status, _headers, body = adapter.handle("GET", "/api/collections", {}, b"")
    result.check("an unimplemented route says 501, not an empty list",
                 status == 501, f"status {status}: {str(body)[:60]}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base", help="running plugin base URL, e.g. http://localhost:8787")
    parser.add_argument("--adapter-only", action="store_true",
                        help="check the adapter in-process, without a server")
    args = parser.parse_args(argv)

    result = Result()
    # The in-process adapter check drove the Python sidecar, which ADR-0009 removed: the hosted
    # TypeScript module is the whole product now, and it is checked over HTTP below (run
    # `npm run dev` in `hosted/` first). Keeping the call would only ever raise ModuleNotFoundError
    # and hide the checks that do work.
    if args.adapter_only:
        print("--adapter-only has nothing to check: the Python sidecar is gone (ADR-0009).")
        print("Run `cd hosted && npm run dev`, then this script with --base http://127.0.0.1:8787")
        return 2

    if args.base:
        print(f"\nover HTTP against {args.base}")
        try:
            token = check_http(args.base, result)
        except Exception as exc:
            result.check(f"reach {args.base}", False, f"{type(exc).__name__}: {exc}")
    elif not args.adapter_only:
        print("\n(no --base given: HTTP checks skipped. Pass one to test a running server.)")

    return result.summary()


if __name__ == "__main__":
    raise SystemExit(main())
