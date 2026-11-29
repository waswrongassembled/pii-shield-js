"""Starts the NER sidecar: GLiNER from a local directory, configuration from the environment.

NER_TOKEN (required, 32+ characters), NER_MODEL_DIR (default /models/gliner), NER_HOST (default
127.0.0.1; the Docker image sets 0.0.0.0, publish the port to an internal network only), NER_PORT (8089).
"""

from __future__ import annotations

import os
import sys

from app import ConfigError, make_server


def main() -> int:
    token = os.environ.get("NER_TOKEN", "")
    model_dir = os.environ.get("NER_MODEL_DIR", "/models/gliner")
    try:
        port = int(os.environ.get("NER_PORT", "8089"))
        if not 0 <= port <= 65535:
            raise ValueError
    except ValueError:
        print("pii-shield-ner: NER_PORT must be a port number", file=sys.stderr)
        return 1
    # No network at run time: the model is in the image.
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
    try:
        from gliner import GLiNER  # imported late: the tests run without it

        model = GLiNER.from_pretrained(model_dir, local_files_only=True)
        server = make_server(model, token, os.environ.get("NER_HOST", "127.0.0.1"), port, os.path.basename(model_dir))
    except ConfigError as e:
        print("pii-shield-ner: %s" % e, file=sys.stderr)
        return 1
    print("pii-shield-ner: listening on port %d" % server.server_address[1], file=sys.stderr, flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()

    return 0


if __name__ == "__main__":
    sys.exit(main())
