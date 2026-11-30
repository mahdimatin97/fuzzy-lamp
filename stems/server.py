"""HYBRID DJ PRO stem separation service (local HTTP, standard library only + Demucs).

    python stems/server.py [--port 8765]

API (CORS enabled for the local app):
    GET  /health                      -> {"ok": true, "model": "htdemucs", "sampleRate": 44100, "stems": [...]}
    POST /jobs?sampleRate=44100       body: float32 interleaved stereo PCM at the model rate
                                      -> {"id": "..."}
    GET  /jobs/<id>                   -> {"status": "queued|running|done|error", "progress": 0..1, "error"?}
    GET  /jobs/<id>/stems             -> int16 planar PCM: [stem][channel][frame], stems in
                                         order vocals, drums, bass, other
"""

from __future__ import annotations

import argparse
import json
import queue
import threading
import traceback
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import numpy as np

import separator

JOBS: dict[str, dict] = {}
QUEUE: "queue.Queue[str]" = queue.Queue()
MAX_BODY = 1024 * 1024 * 1024  # 1 GB (~45 min of stereo float32 at 44.1 kHz)


def worker() -> None:
    while True:
        job_id = QUEUE.get()
        job = JOBS[job_id]
        job["status"] = "running"
        try:
            def progress(p: float) -> None:
                job["progress"] = round(float(p), 3)

            job["result"] = separator.separate(job.pop("pcm"), job["sampleRate"], progress)
            job["status"] = "done"
            job["progress"] = 1.0
        except Exception as exc:  # report to the client, keep serving
            traceback.print_exc()
            job["status"] = "error"
            job["error"] = str(exc)


class Handler(BaseHTTPRequestHandler):
    server_version = "HybridDJStems/1.0"

    def _headers(self, code: int, ctype: str = "application/json", length: int | None = None) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        if length is not None:
            self.send_header("Content-Length", str(length))
        self.end_headers()

    def _json(self, code: int, obj: dict) -> None:
        body = json.dumps(obj).encode()
        self._headers(code, length=len(body))
        self.wfile.write(body)

    def log_message(self, fmt: str, *args) -> None:  # quieter logs
        if "/jobs/" not in (args[0] if args else ""):
            super().log_message(fmt, *args)

    def do_OPTIONS(self) -> None:  # CORS pre-flight
        self._headers(204, length=0)

    def do_GET(self) -> None:
        path = urlparse(self.path).path.rstrip("/")
        if path == "/health":
            sr = separator.load_model().samplerate
            return self._json(200, {"ok": True, "model": separator.MODEL_NAME, "sampleRate": sr, "stems": separator.STEM_ORDER})
        parts = path.split("/")
        if len(parts) >= 3 and parts[1] == "jobs" and parts[2] in JOBS:
            job = JOBS[parts[2]]
            if len(parts) == 3:
                return self._json(200, {k: job[k] for k in ("status", "progress", "error") if k in job})
            if len(parts) == 4 and parts[3] == "stems":
                if job["status"] != "done":
                    return self._json(409, {"error": "not ready"})
                data = np.ascontiguousarray(job["result"]).tobytes()
                self._headers(200, "application/octet-stream", len(data))
                self.wfile.write(data)
                return
        self._json(404, {"error": "not found"})

    def do_POST(self) -> None:
        url = urlparse(self.path)
        if url.path.rstrip("/") != "/jobs":
            return self._json(404, {"error": "not found"})
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > MAX_BODY or length % 8:
            return self._json(400, {"error": "body must be float32 interleaved stereo PCM"})
        sr = int(parse_qs(url.query).get("sampleRate", ["44100"])[0])
        raw = self.rfile.read(length)
        pcm = np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).T.copy()
        job_id = uuid.uuid4().hex
        JOBS[job_id] = {"status": "queued", "progress": 0.0, "pcm": pcm, "sampleRate": sr}
        QUEUE.put(job_id)
        self._json(200, {"id": job_id})


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    args = ap.parse_args()
    print(f"loading {separator.MODEL_NAME} …", flush=True)
    separator.load_model()
    threading.Thread(target=worker, daemon=True).start()
    print(f"stem service on http://{args.host}:{args.port}", flush=True)
    ThreadingHTTPServer((args.host, args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
