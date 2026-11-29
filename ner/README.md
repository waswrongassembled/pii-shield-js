# pii-shield NER sidecar

A small HTTP service around [GLiNER](https://github.com/urchade/GLiNER) that finds **names, addresses and
organizations** in German text, which the regexes of pii-shield only find with a salutation or a postcode line.
The library talks to it with `nerDetector()` (docs/ner.md). It sees the **unredacted** text: run it on your own
infrastructure, on an internal network, and nowhere else.

- `POST /v1/ner` with `{ "text", "labels", "threshold" }` returns `[{ "start", "end", "label", "score" }]`
  (offsets in Unicode code points). `Authorization: Bearer <NER_TOKEN>` is required.
- `GET /v1/health` (no token) returns `{ "status": "ok", "model": "..." }`, for `pii-shield doctor --connect`.
- No text in logs, errors or responses: nothing about requests is logged, an unexpected model error is logged by
  its class name only, error responses are fixed phrases. Nothing is stored.
- No network at run time: the model is baked into the image at build time, `HF_HUB_OFFLINE=1`.

## Before the first build (two things this repository cannot pin for you)

The repository was prepared on a machine without access to Hugging Face and PyPI, so two pins are yours to set and
the build refuses to run without them:

1. **Model and revision.** The default model is `urchade/gliner_multi-v2.1` (multilingual, the card names the
   Apache-2.0 license; **check the license on the revision you pin** before use, and name it in your own notice).
   Alternative: `knowledgator/gliner-multitask`. Look up the commit of the revision you evaluated and build with
   `--build-arg NER_MODEL_REVISION=<40-character commit>`. A branch or tag name is refused.
2. **Python packages.** `requirements.in` lists the direct dependencies. Create the lock file with hashes on a
   machine with network access and commit it:
   `pip-compile --generate-hashes --output-file ner/requirements.txt ner/requirements.in`. The Dockerfile installs it
   with `--require-hashes`.

```sh
docker build --build-arg NER_MODEL_REVISION=<commit> -t pii-shield-ner ner/
docker run --rm -e NER_TOKEN="$(openssl rand -hex 24)" --network internal-net pii-shield-ner
```

Do not publish port 8089 on a public interface. The container speaks plain HTTP inside your network.

## Configuration

| Variable        | Meaning                                           |
| --------------- | ------------------------------------------------- |
| `NER_TOKEN`     | Required, at least 32 characters.                 |
| `NER_MODEL_DIR` | Directory of the model, default `/models/gliner`. |
| `NER_HOST`      | Default `127.0.0.1`; the image sets `0.0.0.0`.    |
| `NER_PORT`      | Default `8089`.                                   |

The library side: `PII_SHIELD_NER_URL=http://ner:8089`, `PII_SHIELD_NER_TOKEN` (same token), see docs/ner.md.

## Tests

`python3 -m unittest discover -s ner/tests` (or `npm run test:ner`). They use a stub instead of the model: no model
download, no network, no GPU.
