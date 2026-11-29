"""Bangla speech synthesis sidecar for AgriSense.

Wraps the zabir-nabil/bangla-tts model behind a tiny HTTP API so the Node
backend can turn Bangla text into WAV audio. The model needs TensorFlow 1.14 and
Python 3.7, which is why it runs as a separate process instead of inside the API.

Run it with the legacy interpreter, pointing BANGLA_TTS_DIR at the checkout that
holds model1/ and model2/ (the weights are 628 MB and must not be committed):

    set BANGLA_TTS_DIR=C:\\path\\to\\bangla-tts
    .tts-build\\py37\\python.exe Backend\\agrisense_tts\\server.py

    GET  /health      -> {"status": "ok", "model_loaded": true}
    POST /synthesize  {"text": "..."} -> {"audio_base64", "mime_type", "seconds"}

The graph is built once and kept alive: `bangla_tts.generate()` rebuilds and
restores both models on every call, which costs ~17 s before any audio exists.
"""

import base64
import io
import json
import os
import re
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

REPO = os.environ.get("BANGLA_TTS_DIR", "").strip()
PORT = int(os.environ.get("BANGLA_TTS_PORT", "5050"))
HOST = os.environ.get("BANGLA_TTS_HOST", "127.0.0.1")

# The model's window is 180 tokens including padding and EOS. Keep chunks well
# under it: load_data() raises on anything longer instead of truncating, so an
# unchunked treatment text would fail the request rather than shorten the audio.
MAX_CHUNK = 150
PAUSE_SECONDS = 0.12

if not REPO or not os.path.isdir(REPO):
    sys.exit("BANGLA_TTS_DIR must point at the bangla-tts checkout (model1/, model2/)")
for model_dir in ("model1", "model2"):
    if not os.path.isdir(os.path.join(REPO, model_dir)):
        sys.exit("missing %s in %s" % (model_dir, REPO))

# The model loads weights through relative paths and would re-download them if it
# could not find them, so the working directory must be the checkout.
sys.path.insert(0, REPO)
os.chdir(REPO)

import numpy as np  # noqa: E402
import tensorflow as tf  # noqa: E402
from scipy.io.wavfile import write as wav_write  # noqa: E402

from config import max_T, n_mels, sr  # noqa: E402
from data_load import load_data  # noqa: E402
from graph import Graph  # noqa: E402
from bangla_tts import spectrogram2wav  # noqa: E402

# One TensorFlow session is not safe to drive from two threads.
_lock = threading.Lock()
_model = None


def _build():
    """Builds the graph and restores both checkpoints once, at startup."""
    graph = Graph()
    session = tf.Session()
    session.run(tf.global_variables_initializer())

    text2mel = tf.train.Saver(
        var_list=tf.get_collection(tf.GraphKeys.TRAINABLE_VARIABLES, "Text2Mel")
    )
    text2mel.restore(session, tf.train.latest_checkpoint("model1"))

    ssrn_vars = tf.get_collection(tf.GraphKeys.TRAINABLE_VARIABLES, "SSRN") + tf.get_collection(
        tf.GraphKeys.GLOBAL_VARIABLES, "gs"
    )
    tf.train.Saver(var_list=ssrn_vars).restore(session, tf.train.latest_checkpoint("model2"))
    return graph, session


def _speak_one(text):
    """Synthesises one chunk (<= MAX_CHUNK chars) into a float waveform."""
    graph, session = _model
    length = load_data([text])
    mels = np.zeros((len(length), max_T, n_mels), np.float32)
    prev_max_attentions = np.zeros((len(length),), np.int32)

    for step in range(max_T):
        _gs, _mels, _max_attentions, _alignments = session.run(
            [graph.global_step, graph.Y, graph.max_attentions, graph.alignments],
            {
                graph.L: length,
                graph.mels: mels,
                graph.prev_max_attentions: prev_max_attentions,
            },
        )
        mels[:, step, :] = _mels[:, step, :]
        prev_max_attentions = _max_attentions[:, step]

    magnitudes = session.run(graph.Z, {graph.Y: mels})
    return [spectrogram2wav(mag) for mag in magnitudes]


_SENTENCE = re.compile(r"[^\u0964!?\n]+[\u0964!?]?")


def _chunks(text):
    """Splits on sentence ends, then packs sentences up to MAX_CHUNK characters."""
    sentences = [match.group(0).strip() for match in _SENTENCE.finditer(text)]
    pieces = []
    for sentence in sentences:
        if not sentence:
            continue
        while len(sentence) > MAX_CHUNK:
            pieces.append(sentence[:MAX_CHUNK])
            sentence = sentence[MAX_CHUNK:].strip()
        if sentence:
            pieces.append(sentence)

    chunks = []
    buffer = ""
    for piece in pieces:
        if not buffer:
            buffer = piece
        elif len(buffer) + 1 + len(piece) <= MAX_CHUNK:
            buffer = "%s %s" % (buffer, piece)
        else:
            chunks.append(buffer)
            buffer = piece
    if buffer:
        chunks.append(buffer)
    return chunks


def _join(waveforms):
    """Joins chunks with a short pause and returns 16-bit PCM at the model rate."""
    if not waveforms:
        return np.zeros(int(sr * 0.2), np.int16)
    gap = np.zeros(int(sr * PAUSE_SECONDS), np.float32)
    parts = []
    for index, waveform in enumerate(waveforms):
        if index:
            parts.append(gap)
        parts.append(np.asarray(waveform, np.float32))
    audio = np.concatenate(parts)
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    if peak > 0:
        audio = audio / peak * 0.95
    return (np.clip(audio, -1.0, 1.0) * 32767).astype(np.int16)


def synthesize(text):
    chunks = _chunks(text)
    if not chunks:
        raise ValueError("nothing speakable in text")
    waveforms = []
    with _lock:
        for chunk in chunks:
            waveforms.extend(_speak_one(chunk))
    return _join(waveforms)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.split("?")[0] == "/health":
            self._json(200, {"status": "ok", "model_loaded": _model is not None})
        else:
            self._json(404, {"error": "not_found"})

    def do_POST(self):
        if self.path.split("?")[0] != "/synthesize":
            self._json(404, {"error": "not_found"})
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > 64000:
                self._json(400, {"error": "bad_request"})
                return
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            text = (payload.get("text") or "").strip()
            if not text:
                self._json(400, {"error": "text_required"})
                return

            started = time.time()
            audio = synthesize(text)
            buffer = io.BytesIO()
            wav_write(buffer, sr, audio)
            self._json(
                200,
                {
                    "audio_base64": base64.b64encode(buffer.getvalue()).decode("ascii"),
                    "mime_type": "audio/wav",
                    "voice": "bangla-tts",
                    "language": "bn-BD",
                    "seconds": round(len(audio) / float(sr), 2),
                    "elapsed_seconds": round(time.time() - started, 2),
                },
            )
        except Exception:
            traceback.print_exc()
            self._json(500, {"error": "synthesis_failed"})

    def log_message(self, fmt, *args):
        sys.stderr.write("[tts] %s\n" % (fmt % args))


def main():
    global _model
    print("[tts] loading model from %s" % REPO, flush=True)
    _model = _build()
    print("[tts] ready on http://%s:%d" % (HOST, PORT), flush=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
