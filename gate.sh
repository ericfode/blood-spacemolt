#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
export PATH="$HOME/.blood/bin:$HOME/.blood/default:$HOME/.bun/bin:$PATH"

if git grep --untracked -nE '(^|[^:"])//' -- '*.blood' 'gen/*.ts'; then
  echo "gate: comments are forbidden" >&2
  exit 1
fi

if command -v bun >/dev/null 2>&1; then
  (cd gen && bun install --frozen-lockfile >/dev/null && bun run check)
else
  echo "gate: bun is missing, so the generated files were not compared with the published library" >&2
fi

blood test
blood check
blood lint
echo "gate ok ($(blood --version))"
