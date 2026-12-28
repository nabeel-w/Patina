#!/usr/bin/env bash
# Signs every file in a folder with minisign, and checks each signature with the public key that people will use (#64).
# It runs in release.yml, in a job that builds nothing.
#
#   MINISIGN_SECRET_KEY=… MINISIGN_PASSWORD=… sign-release.sh <folder> <public key file> <version>
set -euo pipefail

folder="$1"
public="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
version="$3"
if [ -z "${MINISIGN_SECRET_KEY:-}" ]; then
  echo "::error::There is no signing key. The maintainer has it, and keeps it in this repository's \"release\" environment on GitHub."
  exit 1
fi

umask 077
secret="$(mktemp)"
trap 'rm -f "$secret"' EXIT
printf '%s\n' "$MINISIGN_SECRET_KEY" > "$secret"

cd "$folder"
sha256sum -- * > ../SHA256SUMS
mv ../SHA256SUMS .
for file in *; do
  # The comment is signed too, so an older file can't be passed off as this version. Patina's window reads the version
  # after the tab, and refuses an update without it (#65).
  printf '%s\n' "${MINISIGN_PASSWORD:-}" | minisign -S -s "$secret" -m "$file" -t "Patina $version, $file"$'\t'"version:$version" > /dev/null
  minisign -V -p "$public" -m "$file"
done
