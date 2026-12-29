#!/bin/sh
set -e
rule=/etc/apparmor.d/patina-cad
if [ "$1" = remove ] || [ "$1" = purge ]; then
  if [ -f "$rule" ]; then
    apparmor_parser --remove "$rule" 2>/dev/null || true
    rm -f "$rule"
  fi
fi
