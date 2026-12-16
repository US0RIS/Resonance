#!/bin/bash
# Builds Resonance.app from this folder. Needs the Xcode Command Line Tools (xcode-select --install).
#   ./build-mac.sh            build into ../Resonance.app
#   ./build-mac.sh --install  also copy it to /Applications and open it
set -euo pipefail
cd "$(dirname "$0")"
HERE="$(pwd)"; ROOT="$(cd .. && pwd)"
if ! command -v swiftc >/dev/null 2>&1; then
  echo "Swift isn't installed. Run:  xcode-select --install   then run this again."; exit 1
fi
VERSION=$(/usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" Info.plist)
echo "▸ Building Resonance $VERSION"
rm -rf build && mkdir -p build
SDK=$(xcrun --sdk macosx --show-sdk-path)
SLICES=()
for ARCH in arm64 x86_64; do
  if swiftc -O -sdk "$SDK" -target "$ARCH-apple-macos12.0" main.swift -o "build/Resonance-$ARCH" 2> "build/swiftc-$ARCH.log"; then
    SLICES+=("build/Resonance-$ARCH")
  else
    if [ "$ARCH" = "arm64" ] && [ "$(uname -m)" = "arm64" ]; then cat "build/swiftc-$ARCH.log"; exit 1; fi
    echo "  (skipped the $ARCH slice)"; [ "$ARCH" = "x86_64" ] || cat "build/swiftc-$ARCH.log"
  fi
done
[ ${#SLICES[@]} -gt 0 ] || { cat build/swiftc-*.log; exit 1; }
APP="$ROOT/Resonance.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
lipo -create "${SLICES[@]}" -output "$APP/Contents/MacOS/Resonance"
cp Info.plist "$APP/Contents/Info.plist"
cp bootstrap.sh splash.html "$APP/Contents/Resources/"
cp "$ROOT/server.py" "$APP/Contents/Resources/"
rsync -a --exclude '.DS_Store' "$ROOT/web" "$APP/Contents/Resources/"
echo "▸ Icon"
ICONSET=build/AppIcon.iconset; mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  sips -z $s $s AppIcon.png --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) AppIcon.png --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"
echo "▸ Signing (ad hoc, for this Mac)"
xattr -cr "$APP"
codesign --force --deep --sign - "$APP" >/dev/null
# first build: bring over playlists + downloads from the browser version in this folder
SUP="$HOME/Library/Application Support/Resonance/data"
if [ -f "$ROOT/data/library.json" ] && [ ! -f "$SUP/library.json" ]; then
  echo "▸ Copying your playlists and downloads from the browser version"
  mkdir -p "$SUP"; ditto "$ROOT/data" "$SUP"
fi
echo "✓ Built $APP"
if [ "${1:-}" = "--install" ]; then
  rm -rf "/Applications/Resonance.app"
  ditto "$APP" "/Applications/Resonance.app"
  echo "✓ Installed to /Applications"
  open "/Applications/Resonance.app"
fi
