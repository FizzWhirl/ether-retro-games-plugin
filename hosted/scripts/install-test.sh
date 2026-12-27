#!/usr/bin/env bash
# Build, check and install the plugin on a test Ether, in that order: nothing is installed unless
# `npm run check` passes. Run from anywhere in the repository.
#
#   hosted/scripts/install-test.sh [--bump]
#
#   --bump             raise the manifest's patch version first, and the version line of
#                      docs/status.md with it (a running install only takes a package whose
#                      version is higher than its own)
#   ETHER_URL          the test instance, default http://localhost:32620
#
#   **Until the repository is public**, the built catalogue's GitHub release cannot be downloaded by
#   an install, so the test package reads a local copy instead: when ~/.ether-test/catalogue holds
#   releases/download/catalogue-<format>/, this serves it on 127.0.0.1:8765 (starting the server if
#   nothing answers there) and installs a package whose bundle and network list point at it. Refresh
#   the copy with:
#     gh release download catalogue-<format> -D ~/.ether-test/catalogue/releases/download/catalogue-<format> --clobber
#   Delete this block, and the folder, when the repository goes public.
#   ETHER_TOKEN_FILE   the owner token, plain or as JSON {"token": ...}; default
#                      ~/.ether-test/<port>.token, one file per instance; or set ETHER_TOKEN itself.
#                      A lost token: the ether-plugins skill, operations.md, "Owner credentials".
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
url="${ETHER_URL:-http://localhost:32620}"
port="$(printf '%s' "$url" | sed -E 's|.*:([0-9]+).*|\1|')"
cd "$root"

if [ "${1:-}" = "--bump" ]; then
  python3 - <<'PY'
import json, re
text = open("manifest.json").read()
version = json.loads(text)["version"]
major, minor, patch = version.split(".")
bumped = f"{major}.{minor}.{int(patch) + 1}"
open("manifest.json", "w").write(re.sub(r'("version":\s*")' + re.escape(version) + '"', r"\g<1>" + bumped + '"', text, count=1))
# The gate compares docs/status.md's version line with the manifest's, so it moves with it.
status = open("docs/status.md").read()
open("docs/status.md", "w").write(status.replace(f"manifest version {version}", f"manifest version {bumped}", 1))
print(f"version {version} -> {bumped}")
PY
fi

token="${ETHER_TOKEN:-}"
token_file="${ETHER_TOKEN_FILE:-$HOME/.ether-test/$port.token}"
if [ -z "$token" ] && [ -f "$token_file" ]; then
  token="$(python3 -c 'import json,sys; t=open(sys.argv[1]).read().strip(); print(json.loads(t)["token"] if t.startswith("{") else t)' "$token_file")"
fi
if [ -z "$token" ]; then
  echo "no owner token for $url: put it in $token_file, or set ETHER_TOKEN_FILE or ETHER_TOKEN" >&2
  exit 2
fi

mkdir -p .tmp
(cd hosted && npm run build >/dev/null && npm run check >"$root/.tmp/check.log" 2>&1) || {
  echo "the gate failed; nothing was installed. Last lines:" >&2
  tail -25 "$root/.tmp/check.log" >&2
  exit 1
}

package="$(scripts/pack.sh .tmp/ether-romm-test.etherpkg)"

catalogue="$HOME/.ether-test/catalogue"
if [ -d "$catalogue/releases/download" ]; then
  format="$(sed -nE 's/^export const INGEST_FORMAT = ([0-9]+);.*/\1/p' hosted/src/sources/ingest.ts)"
  [ -f "$catalogue/releases/download/catalogue-$format/catalogue.json" ] ||
    echo "warning: no local catalogue for import format $format; platforms will be built on the instance" >&2
  if ! curl -s -m 3 -o /dev/null "http://127.0.0.1:8765/releases/download/catalogue-$format/catalogue.json"; then
    nohup python3 -m http.server 8765 --bind 127.0.0.1 --directory "$catalogue" >>"$HOME/.ether-test/catalogue.log" 2>&1 </dev/null &
    disown
    for _ in 1 2 3 4 5 6 7 8 9 10; do curl -s -m 1 -o /dev/null http://127.0.0.1:8765/ && break; sleep 0.5; done
  fi
  stage="$(mktemp -d "${TMPDIR:-/tmp}/ether-romm-local.XXXXXX")"
  (cd "$stage" && unzip -q "$root/$package")
  entry="$(node -p 'require("./manifest.json").ether.runtime.entry')"
  repo="$(sed -nE 's/^export const PREBUILT_REPO = "([^"]+)";/\1/p' hosted/src/sources/prebuilt.ts)"
  grep -q "\"$repo\"" "$stage/$entry" || { echo "PREBUILT_REPO not found in the bundle; nothing installed" >&2; exit 1; }
  sed -i '' "s#\"$repo\"#\"http://127.0.0.1:8765\"#" "$stage/$entry"
  node -e 'const f=process.argv[1]; const m=require(f); m.ether.permissions.network.push("127.0.0.1:8765"); require("fs").writeFileSync(f, JSON.stringify(m, null, 2));' "$stage/manifest.json"
  rm -f "$package"
  (cd "$stage" && zip -X -q -D "$root/$package" $(cd "$stage" && find . -type f | sed 's|^\./||'))
  rm -rf "$stage"
  echo "packaged to read the built catalogue from the local copy (until the repository is public)"
fi
# Since Ether v0.4.0 a multipart install carries the preview's `reviewFingerprint`, or answers 409
# `plugin_review_changed` (`handleInstall`, `internal/plugins/http.go`): preview the same bytes first,
# as octet-stream from the same origin, the only binary body the console API admits (`csrfOK`).
preview="$(curl -sS -m 180 -X POST "$url/ether/api/plugins/install/preview" \
  -H "X-Ether-Request: 1" -H "Authorization: Bearer $token" \
  -H "Origin: $url" -H "Content-Type: application/octet-stream" --data-binary "@$package")"
options="$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]); f=d.get("reviewFingerprint") or sys.exit("preview failed: %s" % d); print(json.dumps({"acceptAddedPermissions": True, "reviewFingerprint": f}))' "$preview")"
# The form field is `package`; `file` answers 400 "The package is missing".
answer="$(curl -sS -m 180 -X POST "$url/ether/api/plugins/install" \
  -H "X-Ether-Request: 1" -H "Authorization: Bearer $token" \
  -F "package=@$package;type=application/zip" \
  --form-string "options=$options")"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); print("installed", d.get("version", d))' "$answer"
