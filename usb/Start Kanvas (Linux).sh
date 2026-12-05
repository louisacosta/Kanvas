#!/bin/sh
# Starts Kanvas from this folder (a USB drive works). Data is kept in the "data" folder next to this file.
cd "$(dirname "$0")" || exit 1
HERE="$(pwd)"
case "$(uname -m)" in aarch64|arm64) ARCH=arm64 ;; *) ARCH=x64 ;; esac
NODE="$HERE/runtime/linux-$ARCH/node"
[ -f "$NODE" ] && [ ! -x "$NODE" ] && chmod +x "$NODE" 2>/dev/null
[ -x "$NODE" ] || NODE="$(command -v node)"
if [ -z "$NODE" ]; then
  echo "Kanvas needs Node.js, and there's no copy in the \"runtime\" folder."
  echo "Rebuild the drive with scripts/build-usb.mjs, or install Node.js 20 or newer from your package manager."
  exit 1
fi
export DATA_DIR="$HERE/data"
exec "$NODE" "$HERE/app/server.js" --open "$@"
