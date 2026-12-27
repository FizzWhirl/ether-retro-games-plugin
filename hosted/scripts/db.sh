#!/usr/bin/env bash
# Read-only SQL against a test Ether's database, and Ether's own log.
# Defaults to the plugin's test instance (docs/operating.md, "The test instance"); ETHER_DB and
# ETHER_STDOUT name another.
#
#   hosted/scripts/db.sh "select ..."
#   hosted/scripts/db.sh logs [text] [--not text]... [--since "YYYY-MM-DD HH:MM"] [--limit n] [--wide]
#                                        the newest plugin log lines, optionally containing text,
#                                        without any line containing a --not text, from a local
#                                        time on; 40 lines of 240 characters unless told otherwise.
#                                        A held download logs [indexers] and [debrid] every poll:
#                                        db.sh logs --not '[indexers]' --not '[debrid]'
#   hosted/scripts/db.sh calls [text]    the newest calls (200 are kept), optionally by route
#   hosted/scripts/db.sh overruns        the newest 30 maintenance slices that ran past their budget, and on what
#   hosted/scripts/db.sh wait [minutes]  block until the next [maintain] line (default 20 minutes),
#                                        then print that run's log lines and the ai:* keys
#   hosted/scripts/db.sh ether [text]
#                                        Ether's own newest log lines for this plugin, e.g. the
#                                        provider's real error behind an `unavailable` ai.complete:
#                                        db.sh ether "ai.complete failed"
#
# Tables worth knowing: plugins_logs(id, plugin, line, created), plugins_calls(route, method,
# status, ms, error, request, response, created), plugins_kv(plugin, kkey, value, size),
# plugin_items(item_ref, title, hints). `created` is seconds.
set -euo pipefail

mode="${1:-}"
if [ "$mode" = "ether" ]; then
  ETHER_STDOUT="${ETHER_STDOUT:-$HOME/.ether-test/romm/stdout.log}"
  if [ ! -f "$ETHER_STDOUT" ]; then
    echo "no log at $ETHER_STDOUT: set ETHER_STDOUT to the file the instance's stdout is written to" >&2
    exit 2
  fi
  grep -F "plugin=community.fizzwhirl.retro-games" "$ETHER_STDOUT" | grep -F -- "${2:-}" | tail -20 | cut -c1-400
  exit 0
fi

ETHER_DB="${ETHER_DB:-$HOME/.ether-test/romm/data/ether.db}"
if [ ! -f "$ETHER_DB" ]; then
  echo "no database at $ETHER_DB: set ETHER_DB to the instance's ether.db" >&2
  exit 2
fi
sqlite="/opt/homebrew/opt/sqlite/bin/sqlite3"
[ -x "$sqlite" ] || sqlite="sqlite3"

text="$(printf '%s' "${2:-}" | sed "s/'/''/g")"

case "$mode" in
  overruns)
    "$sqlite" -readonly "$ETHER_DB" "select json_extract(e.value,'\$.at'), json_extract(e.value,'\$.line') from plugins_kv k, json_each(cast(k.value as text)) e where k.kkey = 'maintain:v1:overruns'"
    ;;
  logs)
    shift
    want=""; since=""; limit=40; width=240; without=""
    while [ $# -gt 0 ]; do
      case "$1" in
        --not) without="$without and instr(line, '$(printf '%s' "${2:?--not text}" | sed "s/'/''/g")') = 0"; shift 2;;
        --since) since="and created >= cast(strftime('%s', '$(printf '%s' "${2:?--since time}" | sed "s/'/''/g")', 'utc') as integer)"; shift 2;;
        --limit) limit="$(printf '%d' "${2:?--limit n}")"; shift 2;;
        --wide) width=2000; shift;;
        *) want="$(printf '%s' "$1" | sed "s/'/''/g")"; shift;;
      esac
    done
    "$sqlite" -readonly "$ETHER_DB" "select datetime(created,'unixepoch','localtime'), substr(line,1,$width) from plugins_logs where (instr(line, '$want') > 0 or '$want' = '') $without $since order by id desc limit $limit"
    ;;
  calls)
    "$sqlite" -readonly "$ETHER_DB" "select datetime(created,'unixepoch','localtime'), method, status, ms, substr(route,1,140) from plugins_calls where instr(route, '$text') > 0 or '$text' = '' order by id desc limit 40"
    ;;
  wait)
    start="$(date +%s)"
    deadline=$((start + 60 * ${2:-20}))
    while [ "$("$sqlite" -readonly "$ETHER_DB" "select count(*) from plugins_logs where created >= $start and instr(line, '[maintain]') > 0")" = 0 ]; do
      [ "$(date +%s)" -ge "$deadline" ] && { echo "no maintenance run in ${2:-20} minutes" >&2; exit 1; }
      sleep 15
    done
    "$sqlite" -readonly "$ETHER_DB" "select datetime(created,'unixepoch','localtime'), substr(line,1,500) from plugins_logs where created >= $start order by id"
    "$sqlite" -readonly "$ETHER_DB" "select kkey, substr(cast(value as text),1,200) from plugins_kv where kkey like 'ai:%' and kkey not like 'ai:covers:%'"
    ;;
  "")
    echo 'usage: db.sh "<sql>" | logs [text] [--not text] [--since time] [--limit n] [--wide] | calls [text] | wait [minutes] | ether [text]' >&2
    exit 2
    ;;
  *)
    "$sqlite" -readonly "$ETHER_DB" "$@"
    ;;
esac
