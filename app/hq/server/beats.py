# Where the beats of a song fall (server/reelfx.js beatsOf), so cuts and zooms can land on them. numpy only, runs on this
# Mac from data/whisper/venv. Ported from claude-video-editing-skills by Viprasol (MIT, see third-party/NOTICE.md):
# spectral flux, tempo from its autocorrelation, then Ellis's dynamic-programming beat tracker.
# stdin {"file": "/abs/song.mp3", "ffmpeg": "/abs/ffmpeg"}   stdout {"bpm": 120.0, "beats": [0.51, ...], "duration": 180.2}
import json
import subprocess
import sys

import numpy as np

SR, NFFT, HOP = 22050, 1024, 256
FPS = SR / HOP
req = json.load(sys.stdin)
pcm = subprocess.run([req["ffmpeg"], "-nostdin", "-v", "error", "-i", req["file"], "-vn", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                     capture_output=True, check=True).stdout
y = np.frombuffer(pcm, dtype=np.float32).astype(np.float64)


def mel_bank(n=64, lo=30.0, hi=8000.0):
    mel, back = lambda f: 2595 * np.log10(1 + f / 700), lambda m: 700 * (10 ** (m / 2595) - 1)
    pts, f = back(np.linspace(mel(lo), mel(hi), n + 2)), np.fft.rfftfreq(NFFT, 1 / SR)
    return np.array([np.clip(np.minimum((f - a) / (c - a), (b - f) / (b - c)), 0, None) for a, c, b in zip(pts, pts[1:], pts[2:])])


def envelope(x):
    x = np.concatenate([np.zeros(NFFT // 2), x, np.zeros(NFFT // 2)])
    frames = np.lib.stride_tricks.sliding_window_view(x, NFFT)[::HOP]
    bank, win, rows = mel_bank().T, np.hanning(NFFT), []
    for i in range(0, len(frames), 4096):
        rows.append(np.log1p(100 * (np.abs(np.fft.rfft(frames[i:i + 4096] * win, axis=1)) @ bank)))
    m = np.concatenate(rows)
    env = np.maximum(0, np.diff(m, axis=0, prepend=m[:1])).sum(axis=1)
    k = int(FPS)
    env = np.maximum(0, env - np.convolve(env, np.ones(k) / k, mode="same"))
    return env / (env.max() + 1e-12)


def period(env):
    x = env - env.mean()
    ac = np.fft.irfft(np.abs(np.fft.rfft(x, 2 * len(x))) ** 2)[:len(x)]
    bpm = 60 * FPS / np.maximum(np.arange(len(ac)), 1)
    score = ac * np.exp(-0.5 * np.log2(bpm / 120) ** 2) * (bpm >= 60) * (bpm <= 200)
    i = int(np.argmax(score))
    if 1 <= i < len(ac) - 1:
        a, b, c = ac[i - 1:i + 2]
        return i + 0.5 * (a - c) / (a - 2 * b + c + 1e-12)
    return float(i)


def track(env, p, tight=100.0):
    local = np.convolve(env, np.exp(-0.5 * (np.arange(-int(p), int(p) + 1) * 32.0 / p) ** 2), mode="same")
    total, back = local.copy(), -np.ones(len(local), dtype=int)
    offs = np.arange(int(round(p / 2)), int(round(2 * p)) + 1)
    pen = -tight * np.log(offs / p) ** 2
    for t in range(offs[0], len(local)):
        prev = t - offs
        ok = prev >= 0
        cand = total[prev[ok]] + pen[ok]
        j = int(np.argmax(cand))
        total[t], back[t] = local[t] + cand[j], prev[ok][j]
    tail = np.arange(max(0, len(local) - int(p)), len(local))
    t, out = int(tail[np.argmax(total[tail])]), []
    while t >= 0:
        out.append(t)
        t = back[t]
    out = np.array(out[::-1])
    strong = np.flatnonzero(local[out] > 0.3 * np.sqrt(np.mean(local ** 2)))  # the silent lead-in and tail have no beat
    return out[strong[0]:strong[-1] + 1] if len(strong) else out[:0]


env = envelope(y) if len(y) > SR * 3 else np.zeros(1)
beats = track(env, period(env)) if env.max() > 0 and len(env) > 200 else np.zeros(0)
times = (beats + 1) * HOP / SR  # the flux peaks one frame before the hit
bpm = 60 / float(np.polyfit(np.arange(len(times)), times, 1)[0]) if len(times) > 2 else 0.0
json.dump({"bpm": round(bpm, 1), "beats": [round(float(t), 3) for t in times], "duration": round(len(y) / SR, 2)}, sys.stdout)
