#!/usr/bin/env bash
# Independent check of `sgantt export --format mspdi`: MPXJ must read the file and its MS Project scheduler
# must reproduce our dates. Dev-only; downloads a JRE and MPXJ into ~/.cache/sgantt-verify on first run.
# Usage: scripts/verify-mspdi.sh [plan.gantt.yaml ...]
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cache="${XDG_CACHE_HOME:-$HOME/.cache}/sgantt-verify"
mkdir -p "$cache"
if [ ! -x "$cache/jre/Contents/Home/bin/java" ] && [ ! -x "$cache/jre/bin/java" ]; then
  os=$(uname -s | sed 's/Darwin/mac/;s/Linux/linux/'); arch=$(uname -m | sed 's/arm64/aarch64/;s/x86_64/x64/')
  echo "downloading a JRE for $os/$arch…"
  curl -sfL "https://api.adoptium.net/v3/binary/latest/21/ga/$os/$arch/jre/hotspot/normal/eclipse" -o "$cache/jre.tgz"
  mkdir -p "$cache/jre" && tar -xzf "$cache/jre.tgz" -C "$cache/jre" --strip-components=1 && rm "$cache/jre.tgz"
fi
java_home="$cache/jre/Contents/Home"; [ -d "$java_home" ] || java_home="$cache/jre"
if [ ! -f "$cache/pkg/whl/mpxj/lib/mpxj.jar" ]; then
  echo "downloading MPXJ…"
  uvx pip download mpxj --no-deps -d "$cache/pkg" -q && (cd "$cache/pkg" && unzip -oq ./*.whl -d whl)
fi
plans=("$@"); [ ${#plans[@]} -gt 0 ] || plans=("$root/packages/core/test/fixtures/website-relaunch.gantt.yaml")
status=0
for plan in "${plans[@]}"; do
  out="$(mktemp -t sgantt).xml"
  (cd "$root" && bun packages/cli/src/main.ts --file "$plan" export --format mspdi -o "$out" >/dev/null)
  echo "== $(basename "$plan")"
  JAVA_HOME="$java_home" uvx -q --with jpype1 python "$root/scripts/mpxj-check.py" "$out" "$cache/pkg/whl/mpxj/lib" || status=1
done
exit $status
