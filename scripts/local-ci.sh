#!/usr/bin/env bash
# The checks GitHub runs on a pull request, run on the Owner's Mac on a commit's exact tree, so the
# Owner's own pull requests spend no Actions minutes (owner, 2026-12-14). On GitHub, ci.yml's and
# compat.yml's jobs skip a pull request the Owner opened; this reports what passed as commit statuses
# named like the jobs, and main's branch protection requires `gate`. Bot pull requests (Dependabot,
# the adoptions), pushes to main, schedules, Claude's runs and releases still run on GitHub.
#
#   scripts/local-ci.sh <commit> [<base>]     run the checks; remember what passed
#   scripts/local-ci.sh --report <commit>     post what passed as statuses on GitHub's copy (after a push)
#
# `gate` is ci.yml's job: actionlint on the workflows, the manifest check, `npm run check`, the
# package and Ether's conformance kit at .github/ether-release (its macOS build, checked against the
# release's checksums). When the change touches what compat.yml's pull requests run on, Grout is driven
# against the plugin (`grout`), and Argosy (`argosy`, a JDK 17 and Gradle) and the RomM shape diff
# (`romm-parity`, Docker) when this machine has what they need; one it cannot run is named, and runs on
# main after the merge and in the daily run. Results are kept in .git/local-ci/<commit>.
set -euo pipefail
common="$(cd "$(git rev-parse --git-common-dir)" && pwd)"
results="$common/local-ci"
cache="$common/local-ci-cache" # downloads and client checkouts kept between runs
ACTIONLINT_VERSION=1.7.12
ACTIONLINT_SHA256_ARM64=aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f
ACTIONLINT_SHA256_AMD64=5b44c3bc2255115c9b69e30efc0fecdf498fdb63c5d58e17084fd5f16324c644

if [ "${1:-}" = --report ]; then
  sha="$(git rev-parse "${2:?commit}^{commit}")"
  [ -s "$results/$sha" ] || { echo "nothing checked here for $sha: run scripts/local-ci.sh $sha first" >&2; exit 1; }
  repo="$(gh repo view --json nameWithOwner -q .nameWithOwner)"
  while read -r context; do
    gh api -X POST "repos/$repo/statuses/$sha" -f state=success -f context="$context" \
      -f description="Passed on the Owner's machine (scripts/local-ci.sh)" >/dev/null
    echo "reported $context on ${sha:0:7}"
  done < "$results/$sha"
  exit 0
fi

sha="$(git rev-parse "${1:?commit}^{commit}")"
base="${2:-origin/main}"
git fetch -q origin main
mkdir -p "$results" "$cache"
rm -f "$results/$sha" "$results/$sha.part"

# A clean copy of exactly that commit.
work="$(mktemp -d)"
git worktree add -q --detach "$work/tree" "$sha"
server=""
cleanup() {
  [ -z "$server" ] || kill "$server" 2>/dev/null || true
  git worktree remove --force "$work/tree" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
cd "$work/tree"

# --- gate: ci.yml's one job ---
lint="$cache/actionlint-$ACTIONLINT_VERSION"
if [ ! -x "$lint/actionlint" ]; then
  case "$(uname -m)" in arm64) arch=arm64 sum=$ACTIONLINT_SHA256_ARM64 ;; *) arch=amd64 sum=$ACTIONLINT_SHA256_AMD64 ;; esac
  mkdir -p "$lint"
  curl -fsSLo "$lint/a.tar.gz" "https://github.com/rhysd/actionlint/releases/download/v$ACTIONLINT_VERSION/actionlint_${ACTIONLINT_VERSION}_darwin_$arch.tar.gz"
  echo "$sum  $lint/a.tar.gz" | shasum -a 256 -c - >/dev/null
  tar xzf "$lint/a.tar.gz" -C "$lint" actionlint
  rm "$lint/a.tar.gz"
fi
SHELLCHECK_OPTS=--severity=warning "$lint/actionlint"

# A Python of its own for jsonschema and requests: Homebrew's refuses a package install (PEP 668).
[ -x "$cache/venv/bin/python3" ] || { python3 -m venv "$cache/venv" && "$cache/venv/bin/pip" install --quiet jsonschema requests; }
PATH="$cache/venv/bin:$PATH"
python3 scripts/check_manifest.py manifest.json
for f in manifest.json settings.schema.json schemas/plugin-manifest.v1.json dat-sources.json; do
  python3 -c "import json,sys; json.load(open(sys.argv[1]))" "$f"
done
(cd hosted && npm ci --silent && npm run check)
pkg="$(scripts/pack.sh)"
GH_TOKEN="$(gh auth token)" ETHER_DIR="$cache" scripts/ether-check.sh "$(cat .github/ether-release)" "$pkg"
echo "gate" >> "$results/$sha.part"

# --- compat.yml, on the paths its pull requests run on ---
if git diff --name-only "$base...$sha" | grep -qE '^(hosted/src/romm/|hosted/src/catalogue\.ts|hosted/src/index-catalogue\.ts|hosted/scripts/serve-fixture\.ts|compat/|\.github/workflows/compat\.yml)'; then
  client() { # name, repo, commit: a checkout of the pinned commit, kept between runs
    local dir="$cache/clients/$1"
    [ -d "$dir/.git" ] || git clone -q "https://github.com/$2.git" "$dir"
    git -C "$dir" fetch -q origin "$3" 2>/dev/null || git -C "$dir" fetch -q origin
    git -C "$dir" checkout -q --force "$3"
    git -C "$dir" clean -qfdx
    echo "$dir"
  }
  compat/serve.sh >/dev/null
  server="$(pgrep -f 'scripts/serve-fixture.ts 8790' | head -1)"
  url=http://127.0.0.1:8790/romm
  skipped=()

  grout="$(client grout "$(jq -r .grout.repo compat/clients.json)" "$(jq -r .grout.commit compat/clients.json)")"
  compat/run-grout.sh "$grout" "$url"
  echo "grout" >> "$results/$sha.part"

  if /usr/libexec/java_home -v 17+ >/dev/null 2>&1 && command -v gradle >/dev/null; then
    argosy="$(client argosy "$(jq -r .argosy.repo compat/clients.json)" "$(jq -r .argosy.commit compat/clients.json)")"
    compat/run-argosy.sh "$argosy" "$url"
    echo "argosy" >> "$results/$sha.part"
  else
    skipped+=("argosy (needs a JDK 17 and Gradle)")
  fi

  if docker info >/dev/null 2>&1; then
    version="$(grep -oE 'ROMM_VERSION = "[^"]+"' hosted/src/romm/routes.ts | cut -d'"' -f2)"
    ROMM_VERSION="$version" docker compose -f compat/romm/compose.yml up -d --wait
    trap 'ROMM_VERSION="$version" docker compose -f compat/romm/compose.yml down -v >/dev/null 2>&1 || true; cleanup' EXIT
    token="$(python3 compat/romm/provision.py)"
    node compat/parity.ts --romm http://127.0.0.1:8080 --romm-token "$token" --plugin "$url"
    echo "romm-parity" >> "$results/$sha.part"
  else
    skipped+=("romm-parity (needs Docker running)")
  fi
  [ ${#skipped[@]} -eq 0 ] || printf 'not run here, so it runs on main after the merge: %s\n' "${skipped[@]}"
fi

mv "$results/$sha.part" "$results/$sha"
echo "passed here: $(paste -sd, "$results/$sha")"
