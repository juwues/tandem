#!/usr/bin/env bash
# Publish the static demo of the current checkout as https://<owner>.github.io/tandem/<name>/ (gh-pages), or remove one.
#   scripts/deploy-preview.sh <name>             name: pr-<n> or proto-<issue>
#   scripts/deploy-preview.sh --remove <name>    drop <name>/ and its index link (nothing to do when it is not there)
# Builds with DEMO_BASE=/tandem/<name>/ and adds one commit to gh-pages that replaces <name>/ and links it from the
# index. No checkout of gh-pages: the commit is built with a scratch index, so it works from any worktree.
# Deep links work because gh-pages' 404.html hands /tandem/(pr|proto)-<n>/… to that preview (src/demo/deeplink.ts).
# Design rounds publish and remove proto-<n> through wf_proto_preview_url / wf_proto_preview_delete (.claude/issue-workflow.sh).
set -euo pipefail
remove=0
if [ "${1:-}" = --remove ]; then remove=1; shift; fi
name=${1:?usage: deploy-preview.sh [--remove] <pr-n|proto-n>}
[[ $name =~ ^(pr|proto)-[0-9]+$ ]] || { echo "name must be pr-<n> or proto-<n> (404.html routes only those)" >&2; exit 64; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

[ $remove = 1 ] || DEMO_BASE="/tandem/$name/" npm run build:demo >/dev/null

git fetch -q origin gh-pages
base=$(git rev-parse FETCH_HEAD)
if [ $remove = 1 ]; then
  git cat-file -e "$base:$name" 2>/dev/null || { echo "$name is not on gh-pages"; exit 0; }
else
  GIT_INDEX_FILE="$tmp/dist.index" git --work-tree=dist/demo add -A -f .
  tree=$(GIT_INDEX_FILE="$tmp/dist.index" git write-tree)
fi

export GIT_INDEX_FILE="$tmp/pages.index"
git read-tree "$base"
git rm -r -q --cached --ignore-unmatch "$name" >/dev/null
git show "$base:index.html" >"$tmp/index.html"
if [ $remove = 1 ]; then
  # the link may carry a query and a hand-written note: `<a href="proto-8/waiting?variant=a">proto-8</a> (…)`
  N="$name" perl -pi -e 's{ · <a href="\Q$ENV{N}\E/[^"]*">[^<]*</a>(?: \([^)]*\))?}{} or s{<a href="\Q$ENV{N}\E/[^"]*">[^<]*</a>(?: \([^)]*\))?(?: · )?}{}' "$tmp/index.html"
  msg="Remove demo preview $name"
else
  git read-tree --prefix="$name/" "$tree"
  grep -q "href=\"$name/" "$tmp/index.html" || sed -i.bak "s|</p>| · <a href=\"$name/\">$name</a></p>|" "$tmp/index.html"
  msg="Demo preview $name (static, demo data, runs in the page)"
fi
git update-index --add --cacheinfo "100644,$(git hash-object -w "$tmp/index.html"),index.html"
commit=$(git commit-tree "$(git write-tree)" -p "$base" -m "$msg")
unset GIT_INDEX_FILE
git push -q origin "$commit:refs/heads/gh-pages"
owner=$(git remote get-url origin | sed -E 's|.*github.com[:/]([^/]+)/.*|\1|')
if [ $remove = 1 ]; then echo "removed https://$owner.github.io/tandem/$name/"; else echo "https://$owner.github.io/tandem/$name/ (GitHub Pages needs about a minute)"; fi
