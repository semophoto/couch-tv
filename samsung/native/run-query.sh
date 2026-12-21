#!/bin/bash
# P1 runner: stage the read-only Couch TV query helper on the TV and run it.
# Transport (P0-proven): root via hyperuart_vddebugmenu. Normal `sdb shell` is
# flaky on this TV (returns closed/empty); the uid-901 appinstall-tpk transport
# is dead on Tizen 10. The helper runs as uid 0.
#
# Usage:
#   run-query.sh            run the already-built helper on the TV
#   BUILD=1 run-query.sh    rebuild first, then run
# Env overrides: SDB, TV, DOTNET
set -u
sdb_bin=${SDB:-/home/hermes/samsung/research-&-scan/tv-optimise/tools/data/tools/sdb}
tv=${TV:-10.10.0.115:26101}
dotnet_bin=${DOTNET:-/home/hermes/samsung/p0-probe/dotnet/dotnet}
here=$(cd "$(dirname "$0")" && pwd)
out="$here/bin/Release/net8.0/linux-arm"
tvdir=/home/owner/share/tmp/sdk_tools
dll="$out/couchhomequery.dll"
rcfile="$out/couchhomequery.runtimeconfig.json"
depsfile="$out/couchhomequery.deps.json"

if [ "${BUILD:-0}" = "1" ]; then
  "$dotnet_bin" publish "$here" -c Release -p:SelfContained=false -p:PublishSingleFile=false || exit 1
fi
[ -f "$dll" ] || { echo "missing $dll; run with BUILD=1" >&2; exit 2; }
[ -f "$rcfile" ] || { echo "missing $rcfile; run with BUILD=1" >&2; exit 2; }

timeout 15 "$sdb_bin" connect "$tv" >/dev/null 2>&1 || true
timeout 20 "$sdb_bin" -s "$tv" push "$dll" "$tvdir/couchhomequery.dll" >/dev/null 2>&1 || { echo "push dll failed" >&2; exit 2; }
timeout 20 "$sdb_bin" -s "$tv" push "$rcfile" "$tvdir/couchhomequery.runtimeconfig.json" >/dev/null 2>&1 || { echo "push runtimeconfig failed" >&2; exit 2; }
timeout 20 "$sdb_bin" -s "$tv" push "$depsfile" "$tvdir/couchhomequery.deps.json" >/dev/null 2>&1 || { echo "push deps.json failed" >&2; exit 2; }

# One-shot root command over hyperuart (same pattern as p0-probe/tvroot.sh).
b=QBEGIN$$
e=QEND$$
s=QDONE$$
raw=$(mktemp)
trap 'rm -f "$raw"' EXIT
timeout 60 "$sdb_bin" -s "$tv" shell "0 hyperuart_vddebugmenu" > "$raw" 2>&1 < <(
  printf '20089999\n94\n7\n1\nx;pkill -f dlogd_sdb;#\n1\nx;echo %s;/usr/bin/dotnet %s/couchhomequery.dll;echo %s;echo %s;#\n' "$b" "$tvdir" "$e" "$s"
  printf '99\n99\n99\n'
) &
spid=$!
for _ in $(seq 1 500); do
  grep -q -a "^$s" "$raw" 2>/dev/null && break
  kill -0 "$spid" 2>/dev/null || break
  sleep 0.1
done
kill -9 "$spid" 2>/dev/null
wait "$spid" 2>/dev/null
tr -d '\r' < "$raw" | awk -v b="$b" -v e="$e" '$0==b{p=1;next} $0==e{p=0} p'