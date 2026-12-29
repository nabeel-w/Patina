#!/bin/sh
# Lets Patina's sandbox start on Ubuntu 24.04, which stops most programs from making a sandbox of their own. Ubuntu 26.04
# allows it by itself, and there this changes nothing that matters.
#
#   sudo sh allow-on-ubuntu.sh
#
# It tells AppArmor, Ubuntu's own protection, that one program may do so: the sandbox launcher beside this script. Nothing
# else on the computer gets the permission. The Debian package runs this when it is installed. On a system that doesn't
# need it, it changes nothing.
set -eu

here=$(cd "$(dirname "$0")" && pwd -P)
launcher=$here/patina-sandbox
[ -f "$launcher" ] || launcher=$here/target/release/patina-sandbox # In a source checkout.
if [ ! -f "$launcher" ]; then
  echo "There is no patina-sandbox in $here. Run \"bun run build\" first, then try again." >&2
  exit 1
fi
if [ ! -f /etc/apparmor.d/abi/4.0 ]; then
  echo "This system doesn't need this step. Nothing was changed."
  exit 0
fi
# The path becomes part of a rule, in which other characters could have a meaning.
case $launcher in
  *[!A-Za-z0-9/._\ -]*)
    echo "The path $launcher has characters that AppArmor could misread. Move Patina to a folder with a plain name, then try again." >&2
    exit 1
    ;;
esac
case $launcher in
  /usr/lib/patina-cad/*) name=patina-cad ;;
  *) name=patina-sandbox-$(printf %s "$launcher" | cksum | cut -d ' ' -f 1) ;; # There can be several copies.
esac

file=/etc/apparmor.d/$name
cat > "$file" <<RULE
# Made by Patina, in allow-on-ubuntu.sh. It may make the namespaces that its sandbox is built from, and is otherwise treated
# like any other program. To undo it: sudo apparmor_parser -R $file && sudo rm $file
abi <abi/4.0>,
include <tunables/global>

profile $name "$launcher" flags=(unconfined) {
  userns,
}
RULE
if [ "$(cat /sys/module/apparmor/parameters/enabled 2>/dev/null)" = Y ]; then
  apparmor_parser --replace "$file"
fi
echo "AppArmor now lets $launcher make a sandbox. The rule is in $file."
