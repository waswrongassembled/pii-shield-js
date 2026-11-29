"""Tests of the NER sidecar with a stub instead of the model: no model, no download, no network."""

import io
import json
import os
import sys
import threading
import unittest
import urllib.error
import urllib.request
from contextlib import redirect_stderr

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import app  # noqa: E402

TOKEN = "synthetic-ner-token-0123456789abcdef"
MARK = "Zzyzx Markierwert"


class Stub:
    """Finds the words it is told to; offsets are code points, as GLiNER's are."""

    def __init__(self, words=None, error=None):
        self.words = words or {}
        self.error = error
        self.calls = []

    def predict_entities(self, text, labels, threshold):
        self.calls.append((text, list(labels), threshold))
        if self.error:
            raise self.error
        found = []
        for word, label in self.words.items():
            at = text.find(word)
            while at != -1:
                found.append({"start": at, "end": at + len(word), "label": label, "score": 0.91234567, "text": word})
                at = text.find(word, at + 1)
        return found


class Running:
    def __init__(self, model, token=TOKEN):
        self.server = app.make_server(model, token, "127.0.0.1", 0)
        self.url = "http://127.0.0.1:%d" % self.server.server_address[1]

    def __enter__(self):
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *exc):
        self.server.shutdown()
        self.server.server_close()

    def call(self, path="/v1/ner", body=None, token=TOKEN, method="POST", raw=None):
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        headers = {"Content-Type": "application/json"}
        if token is not None:
            headers["Authorization"] = "Bearer " + token
        request = urllib.request.Request(self.url + path, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request) as response:
                return response.status, response.read().decode()
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode()


class NerServiceTest(unittest.TestCase):
    def test_finds_entities_with_code_point_offsets(self):
        text = "😀 Brief an Max Beispiel, Lindenweg 12."
        stub = Stub({"Max Beispiel": "person", "Lindenweg 12": "address"})
        with Running(stub) as s:
            status, body = s.call(body={"text": text, "labels": ["person", "address"], "threshold": 0.4})
        self.assertEqual(status, 200)
        found = json.loads(body)
        self.assertEqual([e["label"] for e in found], ["person", "address"])
        for e in found:
            self.assertEqual(sorted(e), ["end", "label", "score", "start"])  # no `text` field
        self.assertEqual(text[found[0]["start"] : found[0]["end"]], "Max Beispiel")  # Python str index = code points
        self.assertEqual(found[0]["score"], 0.9123)
        self.assertEqual(stub.calls, [(text, ["person", "address"], 0.4)])

    def test_default_threshold_and_empty_answer(self):
        stub = Stub()
        with Running(stub) as s:
            self.assertEqual(s.call(body={"text": "Nichts.", "labels": ["person"]}), (200, "[]"))
        self.assertEqual(stub.calls[0][2], 0.5)

    def test_findings_outside_the_text_or_with_unrequested_labels_are_dropped(self):
        class Odd:
            def predict_entities(self, text, labels, threshold):
                return [
                    {"start": 0, "end": 99, "label": "person", "score": 0.9},
                    {"start": 0, "end": 3, "label": "secret", "score": 0.9},
                    {"start": 2, "end": 2, "label": "person", "score": 0.9},
                    {"start": 0, "end": 3, "label": "person", "score": 0.9},
                ]

        with Running(Odd()) as s:
            _, body = s.call(body={"text": "Max Beispiel", "labels": ["person"]})
        self.assertEqual(json.loads(body), [{"start": 0, "end": 3, "label": "person", "score": 0.9}])

    def test_token_is_required(self):
        with Running(Stub()) as s:
            body = {"text": "x", "labels": ["person"]}
            self.assertEqual(s.call(body=body, token=None)[0], 401)
            self.assertEqual(s.call(body=body, token="wrong")[0], 401)
            self.assertEqual(s.call(body=body, token=TOKEN + "x")[0], 401)
            self.assertEqual(s.call(body=body)[0], 200)

    def test_invalid_requests_are_refused_without_quoting_the_body(self):
        bad = [
            {"labels": ["person"]},
            {"text": 5, "labels": ["person"]},
            {"text": MARK},
            {"text": MARK, "labels": []},
            {"text": MARK, "labels": "person"},
            {"text": MARK, "labels": [1]},
            {"text": MARK, "labels": ["x" * 65]},
            {"text": MARK, "labels": ["l%d" % i for i in range(21)]},
            {"text": MARK, "labels": ["person"], "threshold": 2},
            {"text": MARK, "labels": ["person"], "threshold": "0.5"},
            {"text": MARK, "labels": ["person"], "threshold": True},
        ]
        with Running(Stub()) as s:
            for body in bad:
                status, answer = s.call(body=body)
                self.assertEqual(status, 400, body)
                self.assertNotIn("Zzyzx", answer)
            self.assertEqual(s.call(raw=b"[1]")[0], 400)
            status, answer = s.call(raw=("{" + MARK).encode())
            self.assertEqual(status, 400)
            self.assertNotIn("Zzyzx", answer)

    def test_too_long_text_is_refused(self):
        stub = Stub()
        with Running(stub) as s:
            status, _ = s.call(body={"text": "a" * (app.MAX_TEXT_CHARS + 1), "labels": ["person"]})
        self.assertEqual(status, 413)
        self.assertEqual(stub.calls, [])

    def test_model_failure_is_a_generic_500_and_the_text_stays_out_of_response_and_log(self):
        stub = Stub(error=RuntimeError("cannot read " + MARK))
        log = io.StringIO()
        with Running(stub) as s, redirect_stderr(log):
            status, answer = s.call(body={"text": "Brief an " + MARK, "labels": ["person"]})
        self.assertEqual(status, 500)
        self.assertEqual(json.loads(answer), {"error": "internal error"})
        self.assertNotIn("Zzyzx", answer + log.getvalue())
        self.assertIn("RuntimeError", log.getvalue())  # the class name only

    def test_health_is_open_and_other_paths_and_methods_are_refused(self):
        with Running(Stub()) as s:
            self.assertEqual(json.loads(s.call("/v1/health", method="GET", token=None)[1])["status"], "ok")
            self.assertEqual(s.call("/v1/other", method="GET", token=None)[0], 404)
            self.assertEqual(s.call("/v1/other", body={}, method="POST")[0], 404)
            self.assertEqual(s.call(body={"text": "x", "labels": ["person"]}, method="PUT")[0], 405)

    def test_nothing_is_logged_for_requests(self):
        log = io.StringIO()
        with Running(Stub({MARK: "person"})) as s, redirect_stderr(log):
            s.call(body={"text": "Brief an " + MARK, "labels": ["person"]})
            s.call(body={"text": "x"}, token="wrong")
        self.assertEqual(log.getvalue(), "")

    def test_a_short_token_is_a_configuration_error(self):
        with self.assertRaises(app.ConfigError) as caught:
            app.make_server(Stub(), "short")
        self.assertNotIn("short", str(caught.exception).replace("at least", ""))


if __name__ == "__main__":
    unittest.main()
