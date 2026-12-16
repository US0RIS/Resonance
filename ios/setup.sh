#!/bin/bash
# One-time setup for the Resonance iPhone app. Run from anywhere:  bash ios/setup.sh
# Fetches (1) python.org's official iOS build of Python and (2) the pure-Python packages the
# server needs on the phone (yt-dlp, its JavaScript challenge solver scripts, certifi).
# Nothing here needs pip, Homebrew or a virtualenv: just curl, unzip and macOS's python3.
set -euo pipefail
cd "$(dirname "$0")"
PY_VER="3.15.3"

if [ ! -d Python.xcframework ]; then
  echo "▸ Downloading Python $PY_VER for iOS (python.org, ~85 MB)…"
  curl -fL --progress-bar -o /tmp/python-ios.tgz "https://www.python.org/ftp/python/$PY_VER/python-$PY_VER-iOS-XCframework.tar.gz"
  rm -rf /tmp/python-ios && mkdir -p /tmp/python-ios
  tar xzf /tmp/python-ios.tgz -C /tmp/python-ios
  mv /tmp/python-ios/Python.xcframework ./Python.xcframework
  rm -rf /tmp/python-ios /tmp/python-ios.tgz
else
  echo "✓ Python.xcframework already here"
fi

echo "▸ Fetching yt-dlp, yt-dlp-ejs and certifi from PyPI…"
rm -rf app_packages && mkdir -p app_packages
for pkg in yt-dlp yt-dlp-ejs certifi; do
  url=$(curl -fsSL "https://pypi.org/pypi/$pkg/json" | /usr/bin/python3 -c 'import json,sys; d=json.load(sys.stdin); print(next(u["url"] for u in d["urls"] if u["filename"].endswith("-py3-none-any.whl")))')
  curl -fsSL -o "/tmp/$pkg.whl" "$url"
  unzip -q -o "/tmp/$pkg.whl" -d app_packages
  rm -f "/tmp/$pkg.whl"
  echo "  ✓ $(basename "$url")"
done
rm -rf app_packages/*.dist-info app_packages/*.data

echo
echo "Done. Next:"
echo "  1. open ios/Resonance.xcodeproj"
echo "  2. Resonance target ▸ Signing & Capabilities ▸ Team: pick your Apple ID (a free one works)"
echo "     If Xcode says the bundle id is taken, change 'local.resonance.app' to anything unique."
echo "  3. Plug in your iPhone (Developer Mode on), pick it as the run destination, press ⌘R."
open Resonance.xcodeproj 2>/dev/null || true
