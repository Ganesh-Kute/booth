"""Local test server for booth: serves the app with no caching, and accepts PUT uploads into test/_out/
(the test page uploads its export here so tools/check_export.py can read it).
    python test/serve.py 8765"""
import http.server, os, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "test", "_out")


class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k): super().__init__(*a, directory=ROOT, **k)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store"); super().end_headers()

    def do_PUT(self):
        os.makedirs(OUT, exist_ok=True)
        name = os.path.basename(self.path.split("?")[0]) or "upload.bin"
        n = int(self.headers.get("Content-Length", 0))
        with open(os.path.join(OUT, name), "wb") as f: f.write(self.rfile.read(n))
        self.send_response(201); self.end_headers()


H.extensions_map[".js"] = "text/javascript"; H.extensions_map[".webmanifest"] = "application/manifest+json"
http.server.ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1]) if len(sys.argv) > 1 else 8765), H).serve_forever()
