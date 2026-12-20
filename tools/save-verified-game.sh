#!/usr/bin/env bash
# Stage only the completed game's files first. No network publication.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
game=${1:?Specify the game slug}
if [[ "$(git rev-parse --is-shallow-repository)" == true ]]; then
  echo "Fetch complete history before saving a standalone bundle." >&2
  exit 1
fi
[[ "$game" =~ ^[a-z0-9-]+$ && -f "$game.html" ]]
grep -Eq "^\\| [^|]*\\b${game}\\b[^|]*\\|" docs/VERIFIED-PROGRESS.md
git diff --quiet || { echo "Unstaged changes. Review the checkpoint first." >&2; exit 1; }
git diff --cached --check
tree=$(git write-tree)
if [[ "$tree" == "$(git rev-parse HEAD^{tree})" ]]; then
  echo "No staged checkpoint." >&2
  exit 1
fi
node --test --test-isolation=none tests/*.test.mjs tests/verified-postgres.mjs
python tests/gold-pilot.py "$game"
git diff --quiet && [[ "$tree" == "$(git write-tree)" ]] || exit 1
git commit -m "Checkpoint verified $game after local SQL and browser tests"
bundle="../verified-$game-$(git rev-parse --short HEAD).bundle"
git bundle create "$bundle" "$(git symbolic-ref HEAD)"
git bundle verify "$bundle"
restore=$(mktemp -d)
git clone -q -b "$(git branch --show-current)" "$bundle" "$restore"
test "$(git -C "$restore" rev-parse HEAD)" = "$(git rev-parse HEAD)"
git -C "$restore" fsck --full
