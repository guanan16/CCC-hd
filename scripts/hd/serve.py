#!/usr/bin/env python3
"""Start the upstream local server with fixed MIME types.

On Windows, Python's mimetypes reads the registry, where another program may
have mapped .js to text/plain. Browsers then refuse the page's module scripts.
"""
import mimetypes
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "server"))
import serve  # noqa: E402

mimetypes.init()
for extension, kind in {
    ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm",
    ".data": "application/octet-stream", ".json": "application/json", ".css": "text/css",
    ".html": "text/html", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json",
}.items():
    mimetypes.add_type(kind, extension)

if __name__ == "__main__":
    serve.main()
