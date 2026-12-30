#!/bin/sh
# Copies the committed orca-plugin/ folder into a checkout of freeskys/spview-orca, for review, commit and tag there.
# Orca's directory needs the manifest at the repository root and SHA-1 commits; this repository has neither.
set -eu
src=$(cd "$(dirname "$0")/.." && pwd)
dest=${1:?usage: scripts/publish-orca.sh <spview-orca checkout>}
[ -n "$dest" ] && [ -d "$dest/.git" ] || { echo "$dest is not a Git checkout" >&2; exit 1; }
case "$(git -C "$dest" remote get-url origin 2>/dev/null)" in
  *freeskys/spview-orca | *freeskys/spview-orca.git) ;;
  *) echo "$dest is not a checkout of freeskys/spview-orca" >&2; exit 1 ;;
esac
[ "$(git -C "$dest" rev-parse --show-object-format)" = sha1 ] || { echo "$dest must use SHA-1 commits" >&2; exit 1; }
[ -z "$(git -C "$dest" status --porcelain)" ] || { echo "$dest has uncommitted changes" >&2; exit 1; }
[ -z "$(git -C "$src" status --porcelain -- orca-plugin LICENSE)" ] || { echo "commit orca-plugin/ first" >&2; exit 1; }
git -C "$dest" rm -rq --ignore-unmatch .
git -C "$src" archive HEAD:orca-plugin | tar -x -C "$dest"
cp "$src/LICENSE" "$dest/LICENSE"
git -C "$dest" add -A
git -C "$dest" status --short
