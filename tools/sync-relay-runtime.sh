#!/usr/bin/env bash
# Replace relay-runtime/ with the Relay runtime source at a given commit (default HEAD) of a local Relay checkout.
#   tools/sync-relay-runtime.sh ~/work/relay-voice-agent-platform 40292b1
set -euo pipefail
relay="${1:?Path to the Relay repository}"
commit="$(git -C "$relay" rev-parse --short "${2:-HEAD}")"
subject="$(git -C "$relay" log -1 --format=%s "$commit")"
here="$(cd "$(dirname "$0")/.." && pwd)"
target="$here/relay-runtime"

rm -rf "$target/services" "$target/packages"
git -C "$relay" archive "$commit:application" \
  services/runtime/pyproject.toml services/runtime/uv.lock services/runtime/README.md \
  services/runtime/relay_runtime services/runtime/scripts services/runtime/Dockerfile \
  packages/agent-schema/agent.schema.json | tar -x -C "$target"
sed -i.bak "s/^Relay commit: .*/Relay commit: $commit ($subject)/" "$target/RELAY_VERSION" && rm "$target/RELAY_VERSION.bak"
echo "relay-runtime/ is now Relay $commit. Compare services/runtime/Dockerfile with relay-voice/Dockerfile.bundled."
