"""Entry point when Resonance runs inside the iPhone app.

The Swift host starts the embedded interpreter on a background thread with this file as the
main script. It sets up what a desktop Python gets for free, then runs the normal server.
"""
import os
import sys

os.environ["RESONANCE_IOS"] = "1"

# Isolated mode (how the app embeds Python) leaves the script's own folder off sys.path,
# and that's where server.py and resonance_jsc.py live.
HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if not os.path.exists(os.path.join(HERE, "server.py")):
    print(f"  ! server.py is missing from {HERE}: {sorted(os.listdir(HERE))}")

# iOS has no OpenSSL certificate store; certifi (bundled in app_packages) provides one.
try:
    import certifi
    os.environ.setdefault("SSL_CERT_FILE", certifi.where())
except Exception as e:  # noqa: BLE001
    print(f"  ! certifi missing, HTTPS may fail: {e}")

# A yt-dlp the in-app updater downloaded beats the one bundled with the app.
data = os.environ.get("RESONANCE_DATA", "")
pylib = os.path.join(data, "pylib")
if data and os.path.isdir(os.path.join(pylib, "yt_dlp")):
    sys.path.insert(0, pylib)

port = os.environ.get("RESONANCE_PORT", "8661")
sys.argv = ["resonance", "--port", port, "--no-browser"]

import server  # noqa: E402

server.main()
