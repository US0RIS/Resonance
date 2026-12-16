#!/bin/bash
# Prepares Resonance's private Python environment (first launch only) and prints status lines
# for the app: "STATUS: …", "ERROR: …", and finally "PYTHON: <path>".
set -u
SUPPORT="$1"; ENV="$SUPPORT/env"; BIN="$SUPPORT/bin"; STAMP="$ENV/.resonance-ok-1"
mkdir -p "$SUPPORT" "$BIN"
say(){ echo "STATUS: $*"; }
ok_py(){ "$1" -c 'import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)' >/dev/null 2>&1; }

if [ -x "$ENV/bin/python3" ] && ok_py "$ENV/bin/python3" && [ -f "$STAMP" ]; then
  :
else
  rm -rf "$ENV"
  BASE=""
  for c in /opt/homebrew/bin/python3 /usr/local/bin/python3 \
           /Library/Frameworks/Python.framework/Versions/Current/bin/python3 \
           /opt/homebrew/opt/python@3.13/bin/python3 /opt/homebrew/opt/python@3.12/bin/python3 /usr/bin/python3; do
    if [ -x "$c" ] && ok_py "$c"; then BASE="$c"; break; fi
  done
  if [ -n "$BASE" ]; then
    say "Setting up Python $("$BASE" -c 'import platform;print(platform.python_version())')…"
    "$BASE" -m venv "$ENV" >/dev/null 2>&1 || { echo "ERROR: Couldn't create a Python environment with $BASE"; exit 1; }
  else
    # no Python 3.10+ on this Mac: fetch a private one with uv (nothing is installed system-wide)
    say "Downloading a private copy of Python (one time, about 40 MB)…"
    if [ "$(uname -m)" = "arm64" ]; then T=aarch64-apple-darwin; else T=x86_64-apple-darwin; fi
    if [ ! -x "$BIN/uv" ]; then
      curl -fsSL "https://github.com/astral-sh/uv/releases/latest/download/uv-$T.tar.gz" -o "$BIN/uv.tgz" \
        || { echo "ERROR: Couldn't download Python. Check your internet connection and try again."; exit 1; }
      tar -xzf "$BIN/uv.tgz" -C "$BIN" --strip-components 1 && rm -f "$BIN/uv.tgz"
    fi
    UV_PYTHON_INSTALL_DIR="$SUPPORT/python" "$BIN/uv" venv --python 3.12 --seed "$ENV" >/dev/null 2>&1 \
      || { echo "ERROR: Couldn't install Python."; exit 1; }
  fi
  say "Installing yt-dlp (one time)…"
  "$ENV/bin/python3" -m pip install --quiet --disable-pip-version-check --upgrade pip >/dev/null 2>&1
  "$ENV/bin/python3" -m pip install --quiet --disable-pip-version-check --upgrade "yt-dlp[default]" deno certifi >/dev/null 2>&1 \
    || { echo "ERROR: Installing yt-dlp failed. Check your internet connection and try again."; exit 1; }
  touch "$STAMP"
fi
echo "CERT: $("$ENV/bin/python3" -c 'import certifi;print(certifi.where())' 2>/dev/null)"
echo "PYTHON: $ENV/bin/python3"
