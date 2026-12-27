#!/usr/bin/env python3
"""Manifest check: Ether's own JSON Schema, then the cross-field rules.

What each side owns
-------------------
`schemas/plugin-manifest.v1.json` is vendored unmodified from the Ether tag
this plugin is pinned to (v0.4.0, `0065701b6`; `docs/upstream/contract.md`). It is the structural
authority: identifier
format, version, kind, the capability vocabulary and which kinds may declare each
one, and every declared object's shape. A manifest that fails it is one the host
rejects.

The schema cannot express **cross-field** rules, and Ether's Go validator in
`internal/plugins/manifest_kinds.go` is still authoritative for those. This
script encodes exactly that remainder, rather than re-implementing the
structural half: a content plugin needs a catalogue capability, `mediaKinds`
and capabilities must agree, level and field keys have formats and uniqueness,
a field may not shadow an envelope key, a facet must name an indexed field or
one of the three envelope keys Ether now allows, sorts are a fixed list,
adapters and setup steps have shape rules, and user-facing text has a style.

Both halves run on every push. Re-vendor `schemas/` and re-run this whenever
the Ether target moves; the checklist is in `docs/upstream/contract.md`.

Usage: python3 scripts/check_manifest.py [path/to/manifest.json]
Requires: pip install jsonschema
"""

from __future__ import annotations

import json
import os
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
# ETHER_MANIFEST_SCHEMA points the check at another Ether's schema (the daily Ether watch uses it).
SCHEMA_PATH = pathlib.Path(os.environ.get("ETHER_MANIFEST_SCHEMA") or ROOT / "schemas" / "plugin-manifest.v1.json")

KIND_KEY_RE = re.compile(r"^[a-z][a-z0-9-]{0,31}$")
FIELD_KEY_RE = re.compile(r"^[a-z][a-zA-Z0-9_]{0,39}$")

FIELD_TYPES = {"string", "int", "float", "bool", "date", "duration", "enum", "strings", "people"}
SORT_KEYS = {"title", "added", "released", "year", "rating", "index"}
AUTH_MODES = {"ether_token", "basic", "none_lan"}
PROTOCOL_HINTS = {"opds", "subsonic", "custom"}
ENVELOPE_KEYS = {
    "id", "title", "sortTitle", "year", "released", "summary",
    "rating", "index", "parentId", "level",
}

#: Envelope keys v0.3.10 accepts in `browse.facets` without a field declaration.
#: `manifest_kinds.go` bypasses the declared+indexed branch for exactly these
#: three; `title`, `summary` and `parentId` stay refused because a facet over
#: free text is a UI hazard.
FACET_ENVELOPE_KEYS = {"year", "released", "rating"}

#: Capabilities that require a mediaKinds block, and are required by one.
CATALOGUE_CAPABILITIES = {"catalog_provider", "kind_resolver"}

BANNED_PHRASES = ("simply", "just", "easily")


class Checker:
    def __init__(self) -> None:
        self.errors: list[str] = []

    def fail(self, where: str, message: str) -> None:
        self.errors.append(f"{where}: {message}")

    def text_style(self, where: str, value: str, limit: int | None = None) -> None:
        """Ether's user-facing-text rules, applied to short labels and summaries."""
        if limit is not None and len(value) > limit:
            self.fail(where, f"is longer than {limit} characters")
        if any(ch in value for ch in "\u2014\u2013"):
            self.fail(where, "must not contain em or en dashes")
        if "!" in value:
            self.fail(where, "must not contain exclamation marks")
        lowered = value.lower()
        for phrase in BANNED_PHRASES:
            if re.search(rf"\b{phrase}\b", lowered):
                self.fail(where, f"must not use the word {phrase}")
        for token in value.split():
            if token[:1].isalpha():
                if token[:1].islower():
                    self.fail(where, "must use sentence case")
                break


def schema_errors(manifest: dict) -> list[str]:
    """Validate against the vendored schema, naming paths the way Ether would."""
    try:
        import jsonschema
    except ImportError:  # pragma: no cover - CI installs it
        return [
            "jsonschema is not installed, so the manifest was not checked against "
            "schemas/plugin-manifest.v1.json. Run: pip install jsonschema"
        ]

    if not SCHEMA_PATH.exists():
        return ["schemas/plugin-manifest.v1.json is missing from the vendored schemas"]

    schema = json.loads(SCHEMA_PATH.read_text())
    validator_cls = jsonschema.validators.validator_for(schema)
    errors = []
    for error in sorted(validator_cls(schema).iter_errors(manifest), key=lambda e: list(e.path)):
        path = ".".join(str(part) for part in error.path) or "<root>"
        errors.append(f"{path}: {error.message}")
    return errors


def check(manifest: dict) -> list[str]:
    """The cross-field rules the JSON Schema cannot express."""
    c = Checker()

    name = manifest.get("name", "")
    if name:
        c.text_style("name", name, 60)

    ether = manifest.get("ether")
    if not isinstance(ether, dict):
        c.fail("ether", "is required for a native plugin")
        return c.errors

    kind = ether.get("kind")
    capabilities = ether.get("capabilities") or []
    has_provider = "catalog_provider" in capabilities
    has_resolver = "kind_resolver" in capabilities
    if kind == "content" and not (has_provider or has_resolver):
        c.fail("ether.capabilities", "a content plugin needs catalog_provider or kind_resolver")

    summary = ether.get("summary")
    if summary is not None and not summary.startswith("$t:"):
        c.text_style("ether.summary", summary, 80)

    sidecar = ether.get("sidecar")
    if isinstance(sidecar, dict):
        if not sidecar.get("command"):
            c.fail("ether.sidecar", "needs a command")
        if not (sidecar.get("docker") or sidecar.get("download") or sidecar.get("command")):
            c.fail("ether.sidecar", "needs docker, download or command")

    runtime = ether.get("runtime")
    if isinstance(runtime, dict) and runtime.get("kind") == "hosted":
        # `entry` is a **compiled JS file** (the schema says so, and Ether's own example is
        # `main.js`). The check this replaces was absent, which is how a manifest came to name
        # `src/plugin.ts` — TypeScript Ether cannot load, so the plugin would install cleanly
        # and then do nothing.
        entry = runtime.get("entry")
        module = runtime.get("module")
        if bool(entry) == bool(module):
            c.fail("ether.runtime", "a hosted runtime needs exactly one of entry or module")
        target = entry or module
        if isinstance(target, str):
            if entry and not target.endswith(".js"):
                c.fail("ether.runtime.entry", f"must be a compiled .js file, not {target!r}")
            # A path that does not exist ships a plugin that loads nothing, and nothing before
            # install would notice.
            if not (ROOT / target).exists():
                c.fail("ether.runtime", f"{target!r} does not exist; run `cd hosted && npm run build`")
        limits = runtime.get("limits")
        if isinstance(limits, dict):
            memory = limits.get("memoryBytes")
            if isinstance(memory, int) and memory <= 0:
                c.fail("ether.runtime.limits.memoryBytes", "must be positive when declared")

    contributes = ether.get("contributes") or {}
    media_kinds = contributes.get("mediaKinds") or []

    if (has_provider or has_resolver) and not media_kinds:
        c.fail("ether.contributes.mediaKinds", "is required for catalog_provider and kind_resolver")
    if not (has_provider or has_resolver) and media_kinds:
        c.fail("ether.contributes.mediaKinds", "needs the catalog_provider or kind_resolver capability")

    kind_keys: set[str] = set()
    for i, mk in enumerate(media_kinds):
        base = f"ether.contributes.mediaKinds[{i}]"
        key = mk.get("key", "")
        if not KIND_KEY_RE.match(key):
            c.fail(f"{base}.key", "must be a lower case key, at most 32 characters")
        if key in kind_keys:
            c.fail(f"{base}.key", "must be unique")
        kind_keys.add(key)

        levels = mk.get("levels") or []
        if not 1 <= len(levels) <= 5:
            c.fail(f"{base}.levels", "must have 1 to 5 levels")
        level_keys: set[str] = set()
        for j, level in enumerate(levels):
            lkey = level.get("key", "")
            if not KIND_KEY_RE.match(lkey):
                c.fail(f"{base}.levels[{j}].key", "must be a lower case key")
            if lkey in level_keys:
                c.fail(f"{base}.levels[{j}].key", "must be unique")
            level_keys.add(lkey)
        if levels and not any(level.get("playable") for level in levels):
            c.fail(f"{base}.levels", "needs a playable level")
        if levels and not any(level.get("container") for level in levels[:-1] or levels):
            # A two-level kind with no container has no browsable parent.
            if len(levels) > 1 and not any(level.get("container") for level in levels):
                c.fail(f"{base}.levels", "needs a container level above the playable one")

        for j, field in enumerate(mk.get("fields") or []):
            fbase = f"{base}.fields[{j}]"
            fkey = field.get("key", "")
            if not FIELD_KEY_RE.match(fkey):
                c.fail(f"{fbase}.key", "must be a lower camel case key")
            if fkey in ENVELOPE_KEYS:
                c.fail(f"{fbase}.key", f"must not shadow the envelope key {fkey!r}")
            if field.get("type") not in FIELD_TYPES:
                c.fail(f"{fbase}.type", f"must be one of {sorted(FIELD_TYPES)}")

        browse = mk.get("browse") or {}
        declared = {f.get("key"): f for f in (mk.get("fields") or [])}
        for sort_key in browse.get("sorts") or []:
            if sort_key not in SORT_KEYS:
                c.fail(f"{base}.browse.sorts", f"unknown sort {sort_key!r}")
        for facet in browse.get("facets") or []:
            if facet in FACET_ENVELOPE_KEYS:
                # v0.3.10 lets these three name host-owned columns directly.
                continue
            field = declared.get(facet)
            if field is None:
                c.fail(f"{base}.browse.facets", f"{facet!r} is not a declared field")
            elif not field.get("indexed"):
                # Ether rejects a non-indexed facet at config load, not at runtime.
                c.fail(f"{base}.browse.facets", f"{facet!r} must be declared indexed")

    # Setup steps (internal/plugins/setup.go). A required step gates the library,
    # so a malformed step is worse than a missing one: the plugin installs and then
    # hides its own content.
    setup = contributes.get("setup") or {}
    if setup:
        steps = setup.get("steps") or []
        if not steps:
            c.fail("ether.contributes.setup.steps", "must list at least one step")
        seen_steps = set()
        for i, step in enumerate(steps):
            base = f"ether.contributes.setup.steps[{i}]"
            key = step.get("key") or ""
            if not KIND_KEY_RE.match(key):
                c.fail(f"{base}.key", "must be a simple key")
            elif key in seen_steps:
                c.fail(f"{base}.key", "must be unique")
            seen_steps.add(key)
            # A step needs a title or a label (validateSetup, setup.go at v0.4.1-beta.1):
            # `label` is linted when present or when there is no `title`.
            title = step.get("title") or ""
            label = step.get("label") or ""
            if title:
                c.text_style(f"{base}.title", title, 60)
            if not title and not label:
                c.fail(f"{base}.label", "is required when there is no title")
            elif label:
                c.text_style(f"{base}.label", label, 60)
            hint = step.get("hint") or ""
            if hint:
                c.text_style(f"{base}.hint", hint, 120)
                if hint.count(".") > 1:
                    c.fail(f"{base}.hint", "must be one sentence")
            test = step.get("test") or ""
            if test and not test.startswith("/"):
                c.fail(f"{base}.test", "must be a plugin route starting with /")

    adapters = contributes.get("frontendAdapters") or []
    if "frontend_adapter" in capabilities and not adapters:
        c.fail("ether.contributes.frontendAdapters", "is required for frontend_adapter")
    if "frontend_adapter" not in capabilities and adapters:
        c.fail("ether.contributes.frontendAdapters", "needs the frontend_adapter capability")

    for i, adapter in enumerate(adapters):
        base = f"ether.contributes.frontendAdapters[{i}]"
        akey = adapter.get("key", "")
        if not KIND_KEY_RE.match(akey):
            c.fail(f"{base}.key", "must be a lower case key, at most 32 characters")
        c.text_style(f"{base}.label", adapter.get("label", ""), 60)
        hint = adapter.get("protocolHint")
        if hint not in PROTOCOL_HINTS:
            c.fail(f"{base}.protocolHint", f"must be one of {sorted(PROTOCOL_HINTS)}")
        prefix = adapter.get("pathPrefix", "")
        if not prefix.startswith("/") or prefix == "/":
            c.fail(f"{base}.pathPrefix", "must be a path below the listener root, such as /romm")
        auth = adapter.get("auth")
        if auth is not None and auth not in AUTH_MODES:
            c.fail(f"{base}.auth", f"must be one of {sorted(AUTH_MODES)}")
        for lib in adapter.get("libraries") or []:
            if lib not in kind_keys:
                c.fail(f"{base}.libraries", f"{lib!r} is not a declared mediaKinds key")

    return c.errors


#: Ether's copy rules (`internal/plugins/manifest.go`, `LintCopy`, v0.3.15): the Go validator applies
#: them at install, and the schema cannot express them. A label that breaks one is a plugin Ether
#: refuses to install or update — found live, when "r-Roms megathread" stopped v0.3.15 installing it.
BANNED_WORDS = re.compile(r"(?i)\b(simply|easily|just)\b")


def lint_copy(text: str, max_len: int) -> str:
    """The reason `text` breaks Ether's copy rules, or "" when it passes."""
    s = text.strip()
    if max_len and len(s) > max_len:
        return f"is longer than {max_len} characters"
    if "\u2014" in s or "\u2013" in s:
        return "must not contain em or en dashes"
    if "!" in s:
        return "must not contain exclamation marks"
    if BANNED_WORDS.search(s):
        return "must not use the words simply, just or easily"
    for ch in s:
        if ch.isalpha():
            if ch.islower():
                return "must use sentence case"
            break
    words = s.split()
    if len(words) >= 3 and sum(1 for w in words if w[0].isupper()) * 3 > len(words) * 2:
        return "must use sentence case"
    return ""


def copy_errors(manifest: dict, base: pathlib.Path) -> list[str]:
    """Ether's copy rules on the strings it lints: description, summary, settings, setup steps."""
    errors: list[str] = []

    def lint(field: str, text: object, max_len: int, one_sentence: bool = False) -> None:
        if not isinstance(text, str) or text.startswith("$t:"):
            return
        reason = lint_copy(text, max_len)
        if reason:
            errors.append(f"{field}: {reason}")
        if one_sentence and text.rstrip(".").count(".") > 0:
            errors.append(f"{field}: must be one sentence")

    lint("description", manifest.get("description"), 300)
    ether = manifest.get("ether", {})
    lint("ether.summary", ether.get("summary"), 80)

    settings = ether.get("settings")
    if isinstance(settings, dict) and isinstance(settings.get("$ref"), str):
        settings = json.loads((base / settings["$ref"]).read_text())

    def walk(node: object, path: str) -> None:
        if isinstance(node, dict):
            lint(f"{path}.label", node.get("label"), 40)
            lint(f"{path}.hint", node.get("hint"), 120, one_sentence=True)
            for key, value in node.items():
                walk(value, f"{path}.{key}")
        elif isinstance(node, list):
            for i, value in enumerate(node):
                walk(value, f"{path}[{i}]")

    walk(settings, "ether.settings")
    # The setup's copy (`validateSetup`, internal/plugins/setup.go at v0.4.1-beta.1): an intro and a
    # closing of up to 300, a title of 60, a body of 300 in one paragraph, labels of 40, field help of 120.
    setup = ether.get("contributes", {}).get("setup", {}) or {}
    lint("ether.contributes.setup.intro", setup.get("intro"), 300)
    lint("ether.contributes.setup.closing", setup.get("closing"), 300)
    for i, step in enumerate(setup.get("steps", []) or []):
        base_field = f"ether.contributes.setup.steps[{i}]"
        lint(f"{base_field}.label", step.get("label"), 60)
        lint(f"{base_field}.hint", step.get("hint"), 120, one_sentence=True)
        lint(f"{base_field}.title", step.get("title"), 60)
        lint(f"{base_field}.body", step.get("body"), 300)
        if isinstance(step.get("body"), str) and any(c in step["body"] for c in "\r\n"):
            errors.append(f"{base_field}.body: must be one short paragraph")
        for label in ("testLabel", "continueLabel", "skipLabel", "actionLabel", "linkLabel"):
            lint(f"{base_field}.{label}", step.get(label), 40)
        for key, help_text in (step.get("fieldHelp") or {}).items():
            lint(f"{base_field}.fieldHelp.{key}", help_text, 120)
    return errors


def main(argv: list[str]) -> int:
    path = pathlib.Path(argv[1] if len(argv) > 1 else "manifest.json")
    try:
        manifest = json.loads(path.read_text())
    except (OSError, ValueError) as exc:
        print(f"{path}: {exc}", file=sys.stderr)
        return 1

    errors = schema_errors(manifest) + check(manifest) + copy_errors(manifest, path.parent)
    if errors:
        for error in errors:
            print(f"{path}: {error}", file=sys.stderr)
        return 1

    ether = manifest["ether"]
    kinds = ether.get("contributes", {}).get("mediaKinds", [])
    adapters = ether.get("contributes", {}).get("frontendAdapters", [])
    print(
        f"{path}: ok against {SCHEMA_PATH.name} "
        f"({len(kinds)} kind(s), {len(adapters)} adapter(s), kind={ether['kind']})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
