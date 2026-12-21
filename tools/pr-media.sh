#!/bin/sh
# Uploads pictures for a pull request description and prints Markdown to paste.
#
# The files go to the `pr-media` branch, in a folder named after the current
# branch, so they never land on main. Links point at the exact commit, so they
# keep working after later uploads.
#
# Usage: tools/pr-media.sh after.png [before.png demo.webp ...]
# PR_MEDIA_REMOTE and PR_MEDIA_REPO (owner/name) override the defaults.
set -eu
[ $# -gt 0 ] || { echo "usage: $0 file..." >&2; exit 1; }

remote=${PR_MEDIA_REMOTE:-origin}
repo=${PR_MEDIA_REPO:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}
branch=$(git rev-parse --abbrev-ref HEAD)
dir=$(printf %s "$branch" | tr / -)

# Build the commit with a private index so the working tree is untouched.
GIT_INDEX_FILE=$(mktemp -u)
export GIT_INDEX_FILE
trap 'rm -f "$GIT_INDEX_FILE"' EXIT

parent=
if git fetch -q "$remote" pr-media 2>/dev/null; then
  parent=$(git rev-parse FETCH_HEAD)
  git read-tree "$parent"
fi
for f in "$@"; do
  git update-index --add --cacheinfo "100644,$(git hash-object -w "$f"),$dir/$(basename "$f")"
done
tree=$(git write-tree)
commit=$(git commit-tree "$tree" ${parent:+-p "$parent"} -m "chore: add PR media for $branch")
git push -q "$remote" "$commit:refs/heads/pr-media"

for f in "$@"; do
  name=$(basename "$f")
  echo "![${name%.*}](https://raw.githubusercontent.com/$repo/$commit/$dir/$name)"
done
