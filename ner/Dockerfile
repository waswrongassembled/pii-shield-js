# NER sidecar (GLiNER): ner/README.md. Build context is this directory:
#   docker build --build-arg NER_MODEL_REVISION=<40-character commit> -t pii-shield-ner ner/
# The model is downloaded at BUILD time only and pinned by commit; the running container has no need for a network.
FROM python:3.12-slim AS build
ARG NER_MODEL=urchade/gliner_multi-v2.1
ARG NER_MODEL_REVISION
RUN echo "$NER_MODEL_REVISION" | grep -Eq '^[0-9a-f]{40}$' \
  || { echo "Set --build-arg NER_MODEL_REVISION to the 40-character commit of the model (a branch or tag is not pinned)." >&2; exit 1; }
ENV NER_MODEL=${NER_MODEL} NER_MODEL_REVISION=${NER_MODEL_REVISION}
WORKDIR /build
# requirements.txt is a lock file with hashes (pip-compile --generate-hashes requirements.in); see README.md.
COPY requirements.txt ./
RUN python -m venv /opt/venv \
  && /opt/venv/bin/pip install --no-cache-dir --require-hashes -r requirements.txt
RUN /opt/venv/bin/python -c "import os; from huggingface_hub import snapshot_download; snapshot_download(os.environ['NER_MODEL'], revision=os.environ['NER_MODEL_REVISION'], local_dir='/models/gliner')" \
  && rm -rf /models/gliner/.cache

FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    HF_HUB_OFFLINE=1 \
    TRANSFORMERS_OFFLINE=1 \
    PATH=/opt/venv/bin:$PATH \
    NER_MODEL_DIR=/models/gliner \
    NER_HOST=0.0.0.0 \
    NER_PORT=8089
COPY --from=build /opt/venv /opt/venv
COPY --from=build /models /models
WORKDIR /app
COPY app.py server.py ./
RUN useradd --system --no-create-home ner
USER ner
EXPOSE 8089
# NER_TOKEN is required (32+ characters). Publish the port to an internal network only: the service sees unredacted text.
CMD ["python", "server.py"]
