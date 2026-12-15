#!/bin/bash
# Double-click to build Resonance.app, install it in /Applications and open it.
cd "$(dirname "$0")" && bash ./build-mac.sh --install
echo; read -n 1 -s -r -p "Press any key to close."
