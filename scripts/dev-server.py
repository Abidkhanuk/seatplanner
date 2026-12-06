"""Static dev server that never caches.

python -m http.server sends Last-Modified, and browsers happily serve ES
modules from cache without revalidating — so edits appear not to take effect.
This sends no-store on everything.

    python scripts/dev-server.py [port]
"""
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class NoCacheHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8010
    handler = partial(NoCacheHandler, directory="public")
    print(f"serving http://127.0.0.1:{port}  (no-store)")
    ThreadingHTTPServer(("127.0.0.1", port), handler).serve_forever()
