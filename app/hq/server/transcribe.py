# What is said in one video, with times (server/videoask.js transcript()). Runs on this Mac with faster-whisper from
# data/whisper/venv and the base.en model in data/whisper/base.en; nothing leaves the Mac.
# stdin  {"file": "/abs/clip.mp4", "model": "/abs/data/whisper/base.en", "ffmpeg": "/abs/ffmpeg", "every": false}
# stdout {"lang": "en", "segments": [{"s": 0.0, "e": 2.4, "t": "text", "words": [[0.0, 0.3, "word"], ...]}]}
# "every": true is a second listen that writes down the ums and doubled words too, which Whisper leaves out unless it is
# shown some first (the idea is video-editing-skill's, MIT). It also makes some up: server/talkclean.js checks each one.
# The sound is read with HQ's own ffmpeg (16 kHz mono floats), not faster-whisper's PyAV reader.
import json
import subprocess
import sys

import numpy as np
from faster_whisper import WhisperModel

UMS = "Um, so, uh, I was, I was, um, like, you know, uh... er, hmm. Yeah, um, so the, the thing, uh, it's, it's good."
req = json.load(sys.stdin)
pcm = subprocess.run([req.get("ffmpeg") or "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-i", req["file"],
                      "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], capture_output=True, check=True).stdout
audio = np.frombuffer(pcm, dtype=np.float32)
if not audio.size:
    json.dump({"lang": "en", "segments": []}, sys.stdout)
    sys.exit(0)
model = WhisperModel(req["model"], device="cpu", compute_type="int8")
r2 = lambda n: round(float(n), 2)


def pieces():
    """Whisper only sees the example for its first 30 s, so a long clip goes in stretches of up to 25 s, parted where it is quietest."""
    at, rate = 0, 16000
    while len(audio) - at > 26 * rate:
        block = audio[at + 14 * rate:at + 25 * rate]
        loud = np.convolve(block ** 2, np.ones(rate // 4), mode="valid")[::160]
        cut = at + 14 * rate + int(np.argmin(loud)) * 160 + rate // 8
        yield at / rate, audio[at:cut]
        at = cut
    yield at / rate, audio[at:]


out = []
if req.get("every"):
    parts = [(t, model.transcribe(x, language="en", word_timestamps=True, vad_filter=True, beam_size=1, initial_prompt=UMS,
                                  condition_on_previous_text=False)[0]) for t, x in pieces()]
else:
    parts = [(0, model.transcribe(audio, language="en", word_timestamps=True, vad_filter=True, beam_size=1)[0])]
for t, segments in parts:
    for seg in segments:
        words = [[r2(t + w.start), r2(t + w.end), w.word.strip()] for w in (seg.words or []) if w.word.strip()]
        out.append({"s": r2(t + seg.start), "e": r2(t + seg.end), "t": seg.text.strip(), "words": words})
json.dump({"lang": "en", "segments": out}, sys.stdout)
