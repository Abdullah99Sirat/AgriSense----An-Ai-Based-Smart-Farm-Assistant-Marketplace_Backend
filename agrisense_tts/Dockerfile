# Bangla speech sidecar.
#
# The model is TensorFlow 1.14 on Python 3.7, and TF 1.14 has no wheels for
# arm64, so this image is linux/amd64 only. That platform pin is deliberate:
# without it a build on an Apple Silicon or ARM host produces a container that
# fails at import time instead of at build time.
FROM --platform=linux/amd64 python:3.7.17-slim-bullseye

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    TF_CPP_MIN_LOG_LEVEL=2

# libsndfile1 for librosa/soundfile, libgomp1 for TensorFlow's OpenMP runtime.
#
# Python 3.7's last image is built on Debian 11, which is past end-of-life: the
# live deb.debian.org and security.debian.org suites now 404. Repointing at the
# Debian archive is what keeps this stage buildable at all — without it apt-get
# exits 100 on every package. The archive's Release files are expired by design,
# hence Check-Valid-Until.
RUN set -eux; \
    sed -ri \
      -e 's|https?://deb\.debian\.org/debian|http://archive.debian.org/debian|g' \
      -e 's|https?://security\.debian\.org/debian-security|http://archive.debian.org/debian-security|g' \
      -e 's|https?://deb\.debian\.org/debian-security|http://archive.debian.org/debian-security|g' \
      -e '/-updates/d' \
      /etc/apt/sources.list; \
    echo 'Acquire::Check-Valid-Until "false";' > /etc/apt/apt.conf.d/99archive; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      ca-certificates curl git libsndfile1 libgomp1; \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt ./
RUN pip install --upgrade "pip==24.0" && pip install -r requirements.txt

# The repository holds the small checkpoint metadata (checkpoint, .index); the
# two 300 MB data files are hosted separately because GitHub would not take them.
# The upstream generator re-downloads them on first run, which is why the
# working directory must be the checkout.
ARG MODEL_REPO=https://github.com/zabir-nabil/bangla-tts.git
ARG WEIGHTS_BASE=https://gitlab.com/zabir-nabil/bangla_tts_weights/raw/master
RUN git clone --depth 1 "$MODEL_REPO" /models/bangla-tts \
 && curl -fL --retry 3 --retry-delay 5 -o /models/bangla-tts/model1/model_gs_301k.data-00000-of-00001 \
      "$WEIGHTS_BASE/model_gs_301k.data-00000-of-00001" \
 && curl -fL --retry 3 --retry-delay 5 -o /models/bangla-tts/model2/model_gs_300k.data-00000-of-00001 \
      "$WEIGHTS_BASE/model_gs_300k.data-00000-of-00001" \
 && rm -rf /models/bangla-tts/.git \
 && chown -R 10001:10001 /models

COPY server.py /app/server.py

# Run as a non-root user. The weights are read once at startup and never
# written, so the process needs no privileges at any point — and TensorFlow
# 1.14 is the oldest thing in this stack, so it should not hold root if it is
# ever driven somewhere it should not be.
#
# The models are chowned above, in the layer that creates them, not here: an
# OCI layer stores the whole file again when only its ownership changes, so
# chowning them in a separate layer would add ~600 MB to the image.
RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin appuser \
 && chown -R appuser:appuser /app
USER appuser

# 0.0.0.0 inside the container: the sidecar is only reachable on the compose
# network, never published to the host.
ENV BANGLA_TTS_DIR=/models/bangla-tts \
    BANGLA_TTS_HOST=0.0.0.0 \
    BANGLA_TTS_PORT=5050

EXPOSE 5050
# Loading both checkpoints takes ~20 s, so the start period is deliberately wide.
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=5 \
  CMD python -c "import urllib.request, sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:5050/health', timeout=3).status == 200 else 1)"

CMD ["python", "/app/server.py"]
