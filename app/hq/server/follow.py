# Where something in the picture goes while the camera moves, for the circles and arrows server/reelfx.js puts on a reel.
# stdin: { file, w, h, marks: [{ a, z, pin, x, y, bw, bh }] }. file is raw 8-bit gray frames, w by h. a to z are the frames to
# cover, pin the frame the thing was seen in, x, y its middle and bw, bh its size there, 0 to 1 of the picture.
# stdout: one per mark, { a, z, path: [[x, y], …] } with a place for each frame from a to z, or null when there is nothing to
# hold on to (a bare wall). It covers only the frames the thing could be found in.
import json, sys
import numpy as np
from numpy.lib.stride_tricks import sliding_window_view

REACH = 26  # pixels a thing may move between two frames, over what it was already moving
ask = json.load(sys.stdin)
W, H = ask['w'], ask['h']
film = np.fromfile(ask['file'], np.uint8)
film = film[: len(film) // (W * H) * (W * H)].reshape(-1, H, W)


def follow(m):
    n = len(film)
    if not n: return None
    pin = min(max(m['pin'], 0), n - 1)
    hw, hh = (int(min(64, max(20, s))) for s in (m['bw'] * W / 2 + 6, m['bh'] * H / 2 + 6))
    pad = REACH + max(hw, hh) + 2
    frame = lambda i: np.pad(film[i], pad, mode='edge').astype(np.float32)
    cut = lambda f, x, y: f[y + pad - hh:y + pad + hh + 1:2, x + pad - hw:x + pad + hw + 1:2]
    norm = lambda p: (p - p.mean()) / (np.sqrt(((p - p.mean()) ** 2).sum()) + 1e-6)
    x0, y0 = m['x'] * (W - 1), m['y'] * (H - 1)
    first = cut(frame(pin), round(x0), round(y0))
    if first.std() < 5: return None

    def walk(step, stop):
        x, y, vx, vy, form, off, weak, out = x0, y0, 0.0, 0.0, norm(first), (x0 - round(x0), y0 - round(y0)), 0, []
        i = pin + step
        while 0 <= i < n and i != stop + step:
            f = frame(i)
            gx, gy = (int(np.clip(round(v), 0, m1)) for v, m1 in ((x - off[0] + vx, W - 1), (y - off[1] + vy, H - 1)))
            area = f[gy + pad - hh - REACH:gy + pad + hh + REACH + 1, gx + pad - hw - REACH:gx + pad + hw + REACH + 1]
            win = sliding_window_view(area, (2 * hh + 1, 2 * hw + 1))[:, :, ::2, ::2]
            mean = win.mean((2, 3))
            power = np.sqrt(np.maximum(np.einsum('ijkl,ijkl->ij', win, win) - mean ** 2 * form.size, 1e-3))
            score = np.einsum('ijkl,kl->ij', win, form) / power
            j, k = np.unravel_index(score.argmax(), score.shape)
            top = score[j, k]
            if top < 0.55:
                weak += 1  # a blurred frame or two: carry on the way it was going
                if weak > 2: break
                x, y = x + vx, y + vy
            else:
                weak = 0
                peak = lambda a, b, c: 0.0 if a + c - 2 * b >= -1e-6 else float(np.clip((a - c) / (2 * (a + c - 2 * b)), -0.5, 0.5))
                dx = peak(score[j, k - 1], top, score[j, k + 1]) if 0 < k < score.shape[1] - 1 else 0.0
                dy = peak(score[j - 1, k], top, score[j + 1, k]) if 0 < j < score.shape[0] - 1 else 0.0
                px, py = gx + int(k) - REACH, gy + int(j) - REACH
                nx, ny = px + dx + off[0], py + dy + off[1]
                vx, vy, x, y = nx - x, ny - y, nx, ny
                if top < 0.82 and 0 <= px < W and 0 <= py < H:  # it has turned or grown: look for how it looks now
                    form, off = norm(cut(f, px, py)), (x - px, y - py)
            if not (0.06 * W < x < 0.94 * W and 0.04 * H < y < 0.96 * H): break
            out.append((x, y))
            i += step
        return out[:len(out) - weak] if weak else out

    ahead, back = walk(1, max(m['z'], pin)), walk(-1, min(m['a'], pin))
    path = np.array(back[::-1] + [(x0, y0)] + ahead)
    start = pin - len(back)
    if len(path) > 4:  # take the jitter out
        far = np.pad(path, ((1, 1), (0, 0)), mode='edge')
        path = (far[:-2] + 2 * far[1:-1] + far[2:]) / 4
    a, z = max(start, m['a']), min(start + len(path) - 1, m['z'])
    if z < a: return {'a': a, 'z': a - 1, 'path': []}
    return {'a': a, 'z': z, 'path': [[round(float(x) / (W - 1), 4), round(float(y) / (H - 1), 4)] for x, y in path[a - start:z - start + 1]]}


print(json.dumps([follow(m) for m in ask['marks']]))
