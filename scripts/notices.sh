#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)
# Puts the license notice at the top of every source file that has none.
# With --check it changes nothing, lists the files without one and fails.
# Left out: migrations (their text is checksummed once applied), Frost Script
# sources (readers see them as they are), pictures, JSON and settings.
set -euo pipefail
cd "$(dirname "$0")/.."

spdx='SPDX-License-Identifier: AGPL-3.0-only'
credit='Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)'
missing=0

while IFS= read -r f; do
  missing=$((missing + 1))
  if [ "${1:-}" = --check ]; then echo "$f"; continue; fi
  case "$f" in
    *.css) notice="/* $spdx"$'\n'"   $credit */" ;;
    *.html) notice="<!-- $spdx"$'\n'"     $credit -->" ;;
    *.sh) notice="# $spdx"$'\n'"# $credit" ;;
    *) notice="// $spdx"$'\n'"// $credit" ;;
  esac
  # A shebang and a doctype stay the first line.
  first=$(head -n 1 "$f")
  case "$first" in
    '#!/'*|'<!doctype'*|'<!DOCTYPE'*) { echo "$first"; echo "$notice"; tail -n +2 "$f"; } > "$f.notice" ;;
    *) { echo "$notice"; echo; cat "$f"; } > "$f.notice" ;;
  esac
  cat "$f.notice" > "$f"   # keeps the file's mode
  rm "$f.notice"
done < <(git ls-files -z --cached --others --exclude-standard -- '*.rs' '*.ts' '*.tsx' '*.css' '*.js' '*.html' '*.sh' | xargs -0 grep -L 'SPDX-License-Identifier:' || true)

if [ "${1:-}" = --check ] && [ "$missing" -gt 0 ]; then
  echo "$missing source files have no license notice: run ./scripts/notices.sh" >&2
  exit 1
fi
