# NER sidecar (GLiNER): ner/README.md. Build context is this directory:
#   docker build -t pii-shield-ner ner/
# Model and base model are downloaded at BUILD time only, pinned by commit (override with --build-arg
# NER_MODEL_REVISION / NER_BASE_REVISION, 40 hex characters); the running container needs no network.
FROM python:3.12-slim AS build
ARG NER_MODEL=urchade/gliner_multi-v2.1
# urchade/gliner_multi-v2.1 (Apache-2.0)
ARG NER_MODEL_REVISION=443d26d654e0324125a96bebd8e796c14ff2efe6
# GLiNER loads tokenizer and config of its base model from the hub at start (gliner_config.json: model_name).
# Offline, transformers resolves the base model by the ref "main": refs/main is written by hand below, because
# snapshot_download with a commit does not write it. Only model.safetensors is taken (no pickle file).
# microsoft/mdeberta-v3-base (MIT)
ARG NER_BASE_MODEL=microsoft/mdeberta-v3-base
ARG NER_BASE_REVISION=a0484667b22365f84929a935b5e50a51f71f159d
RUN for rev in "$NER_MODEL_REVISION" "$NER_BASE_REVISION"; do \
      echo "$rev" | grep -Eq '^[0-9a-f]{40}$' \
      || { echo "NER_MODEL_REVISION and NER_BASE_REVISION must be 40-character commits (a branch or tag is not pinned)." >&2; exit 1; }; \
    done
ENV NER_MODEL=${NER_MODEL} NER_MODEL_REVISION=${NER_MODEL_REVISION} \
    NER_BASE_MODEL=${NER_BASE_MODEL} NER_BASE_REVISION=${NER_BASE_REVISION} \
    HF_HOME=/hf
WORKDIR /build
# requirements.txt is a lock file with hashes (pip-compile --generate-hashes requirements.in); see README.md.
COPY requirements.txt ./
RUN python -m venv /opt/venv \
  && /opt/venv/bin/pip install --no-cache-dir --require-hashes -r requirements.txt
RUN /opt/venv/bin/python -c "import os; from huggingface_hub import snapshot_download; snapshot_download(os.environ['NER_MODEL'], revision=os.environ['NER_MODEL_REVISION'], local_dir='/models/gliner', allow_patterns=['gliner_config.json', 'model.safetensors']); snapshot_download(os.environ['NER_BASE_MODEL'], revision=os.environ['NER_BASE_REVISION'], allow_patterns=['config.json', 'tokenizer_config.json', 'spm.model'])" \
  && rm -rf /models/gliner/.cache \
  && base="/hf/hub/models--$(echo "$NER_BASE_MODEL" | sed 's|/|--|g')" \
  && mkdir -p "$base/refs" && printf %s "$NER_BASE_REVISION" > "$base/refs/main" \
  && chmod -R a+rX /hf /models

FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    HF_HOME=/hf \
    HF_HUB_OFFLINE=1 \
    TRANSFORMERS_OFFLINE=1 \
    PATH=/opt/venv/bin:$PATH \
    NER_MODEL_DIR=/models/gliner \
    NER_HOST=0.0.0.0 \
    NER_PORT=8089
COPY --from=build /opt/venv /opt/venv
COPY --from=build /models /models
COPY --from=build /hf /hf
WORKDIR /app
COPY app.py server.py ./
RUN useradd --system --no-create-home ner
USER ner
EXPOSE 8089
# NER_TOKEN is required (32+ characters). Publish the port to an internal network only: the service sees unredacted text.
CMD ["python", "server.py"]
