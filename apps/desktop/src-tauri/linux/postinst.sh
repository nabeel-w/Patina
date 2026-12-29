#!/bin/sh
set -e
if [ "$1" = configure ]; then
  # Patina still opens without it, and says what to do when it can't build.
  sh /usr/lib/patina-cad/allow-on-ubuntu.sh || echo "Patina can't build parts until this works." >&2
fi
