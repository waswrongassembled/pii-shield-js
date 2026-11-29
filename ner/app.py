"""NER sidecar for pii-shield: POST /v1/ner finds names, addresses and organizations with GLiNER.

Contract (docs/ner.md): POST /v1/ner {"text", "labels", "threshold"} -> [{"start","end","label","score"}],
offsets in Unicode code points of the received text. Bearer token required. GET /v1/health is open.

The text is personal data: it is never logged, never put into an error response and never kept. Only the
class name of an unexpected error goes to stderr. The model comes from a local directory; nothing is
fetched at run time.
"""

from __future__ import annotations

import hmac
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Protocol

MAX_BODY_BYTES = 1024 * 1024
#: GLiNER reads about 300 tokens; the client sends chunks of ~1,000 characters. More is refused (413).
MAX_TEXT_CHARS = 6000
MAX_LABELS = 20
MAX_LABEL_CHARS = 64
MIN_TOKEN_CHARS = 32


class Model(Protocol):
    def predict_entities(self, text: str, labels: list[str], threshold: float) -> list[dict[str, Any]]: ...


class ConfigError(Exception):
    """The configuration is unusable; the message names the variable, never a value."""


class RequestError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def parse_request(body: bytes) -> tuple[str, list[str], float]:
    """Validates a request body. Messages never quote the body."""
    try:
        data = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        raise RequestError(400, "body is not JSON") from None
    if not isinstance(data, dict):
        raise RequestError(400, "body must be an object")
    text, labels, threshold = data.get("text"), data.get("labels"), data.get("threshold", 0.5)
    if not isinstance(text, str):
        raise RequestError(400, "text must be a string")
    if len(text) > MAX_TEXT_CHARS:
        raise RequestError(413, "text is too long")
    if (
        not isinstance(labels, list)
        or not 1 <= len(labels) <= MAX_LABELS
        or not all(isinstance(label, str) and 1 <= len(label) <= MAX_LABEL_CHARS for label in labels)
    ):
        raise RequestError(400, "labels must be a list of 1 to %d strings" % MAX_LABELS)
    if isinstance(threshold, bool) or not isinstance(threshold, (int, float)) or not 0 <= threshold <= 1:
        raise RequestError(400, "threshold must be a number from 0 to 1")

    return text, labels, float(threshold)


def entities(model: Model, text: str, labels: list[str], threshold: float) -> list[dict[str, Any]]:
    """The model's findings, reduced to the contract (the model's own `text` field is dropped)."""
    found = []
    for item in model.predict_entities(text, labels, threshold):
        start, end, label, score = item["start"], item["end"], item["label"], item["score"]
        if label not in labels or not 0 <= start < end <= len(text):
            continue
        found.append({"start": int(start), "end": int(end), "label": label, "score": round(float(score), 4)})
    found.sort(key=lambda e: (e["start"], e["end"]))

    return found


def make_server(model: Model, token: str, host: str = "127.0.0.1", port: int = 8089, model_name: str = "gliner"):
    """An HTTP server (not started). Raises ConfigError for a short token."""
    if len(token) < MIN_TOKEN_CHARS:
        raise ConfigError("NER_TOKEN must be at least %d characters" % MIN_TOKEN_CHARS)
    lock = threading.Lock()  # one prediction at a time; the model is not thread-safe
    expected = ("Bearer " + token).encode()

    class Handler(BaseHTTPRequestHandler):
        server_version = "pii-shield-ner"
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 - request lines hold no text, but stay silent
            return

        def _send(self, status: int, payload: Any) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/v1/health":
                self._send(200, {"status": "ok", "model": model_name})
            else:
                self._send(404, {"error": "not found"})

        def do_POST(self) -> None:  # noqa: N802
            if self.path != "/v1/ner":
                self._send(404, {"error": "not found"})
                return
            given = (self.headers.get("Authorization") or "").encode()
            if not hmac.compare_digest(given, expected):
                self._send(401, {"error": "unauthorized"})
                return
            try:
                length = int(self.headers.get("Content-Length") or "")
            except ValueError:
                self._send(411, {"error": "Content-Length required"})
                return
            if length < 0 or length > MAX_BODY_BYTES:
                self._send(413, {"error": "body is too large"})
                return
            try:
                text, labels, threshold = parse_request(self.rfile.read(length))
                with lock:
                    found = entities(model, text, labels, threshold)
            except RequestError as e:
                self._send(e.status, {"error": e.message})
                return
            except Exception as e:  # noqa: BLE001 - the model may fail in any way; the message may quote the text
                print("pii-shield-ner: prediction failed (%s)" % type(e).__name__, file=sys.stderr, flush=True)
                self._send(500, {"error": "internal error"})
                return
            self._send(200, found)

        def do_PUT(self) -> None:  # noqa: N802
            self._send(405, {"error": "method not allowed"})

        do_DELETE = do_PATCH = do_PUT  # noqa: N815

    return ThreadingHTTPServer((host, port), Handler)
