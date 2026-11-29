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

## Model, base model and licenses

Both are pinned by commit in the Dockerfile (`ARG`, checked for 40 hex characters; a branch or tag is refused):

| Model                        | Revision                                   | License    | Role                                                                                               |
| ---------------------------- | ------------------------------------------ | ---------- | -------------------------------------------------------------------------------------------------- |
| `urchade/gliner_multi-v2.1`  | `443d26d654e0324125a96bebd8e796c14ff2efe6` | Apache-2.0 | the NER model (`NER_MODEL`, `NER_MODEL_REVISION`)                                                  |
| `microsoft/mdeberta-v3-base` | `a0484667b22365f84929a935b5e50a51f71f159d` | MIT        | base model: GLiNER loads its tokenizer and config at start (`NER_BASE_MODEL`, `NER_BASE_REVISION`) |

GLiNER reads `model_name` from the model's `gliner_config.json` and fetches tokenizer and config of that base model
through `transformers`. With `HF_HUB_OFFLINE=1` that only works from a cache, so the build puts `config.json`,
`tokenizer_config.json` and `spm.model` of the base model into `HF_HOME=/hf`, which the runtime image contains.

**Python packages:** `requirements.in` lists the direct dependencies. Create the lock file with hashes on a machine with
network access and commit it, inside `ner/` with Python 3.12 on Linux x86_64 (the image's platform):
`pip-compile --generate-hashes --allow-unsafe --strip-extras --output-file requirements.txt requirements.in`.
The Dockerfile installs it with `--require-hashes`. `--allow-unsafe` pins `setuptools` too, which `--require-hashes` needs.

```sh
docker build -t pii-shield-ner ner/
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
