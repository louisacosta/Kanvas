#!/bin/bash
# Starts Kanvas from this folder (a USB drive works). Data is kept in the "data" folder next to this file.
cd "$(dirname "$0")" || exit 1
HERE="$(pwd)"
case "$(uname -m)" in arm64) ARCH=arm64 ;; *) ARCH=x64 ;; esac
NODE="$HERE/runtime/darwin-$ARCH/node"
[ -f "$NODE" ] && [ ! -x "$NODE" ] && chmod +x "$NODE" 2>/dev/null
[ -x "$NODE" ] || NODE="$(command -v node)"
if [ -z "$NODE" ]; then
  echo "Kanvas needs Node.js, and there's no copy in the \"runtime\" folder."
  echo "Rebuild the drive with scripts/build-usb.mjs, or install Node.js 20 or newer from https://nodejs.org"
  read -r -p "Press Enter to close. "
  exit 1
fi
export DATA_DIR="$HERE/data"
"$NODE" "$HERE/app/server.js" --open "$@" || read -r -p "Press Enter to close. "
