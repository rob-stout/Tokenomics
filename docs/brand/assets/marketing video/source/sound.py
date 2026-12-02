"""Synthesizes the intro's soundtrack from the animation's cue list (cues.json).

Every sound is generated here (no samples, nothing to license). Usage:
    python sound.py cues.json soundtrack.wav
"""
import json
import sys
import wave

import numpy as np

SR = 48_000
rng = np.random.default_rng(7)


def t_axis(sec):
    return np.arange(int(sec * SR)) / SR


def env(n, attack=0.005, decay=0.3):
    t = np.arange(n) / SR
    a = np.clip(t / max(attack, 1e-4), 0, 1)
    return a * np.exp(-t / decay)


def lowpass(x, cutoff):
    """One-pole low-pass; cutoff may be a scalar or a per-sample array (Hz)."""
    cutoff = np.broadcast_to(np.asarray(cutoff, dtype=float), x.shape)
    a = np.exp(-2 * np.pi * cutoff / SR)
    y = np.empty_like(x)
    prev = 0.0
    for i in range(len(x)):
        prev = (1 - a[i]) * x[i] + a[i] * prev
        y[i] = prev
    return y


def sweep(f0, f1, sec, curve="exp"):
    t = t_axis(sec)
    f = f0 * (f1 / f0) ** (t / sec) if curve == "exp" else f0 + (f1 - f0) * t / sec
    return np.sin(2 * np.pi * np.cumsum(f) / SR)


def tone(freq, sec, harmonics=((1, 1.0),), attack=0.005, decay=0.4):
    t = t_axis(sec)
    x = sum(g * np.sin(2 * np.pi * freq * h * t) for h, g in harmonics)
    return x * env(len(t), attack, decay)


def noise(sec):
    return rng.standard_normal(int(sec * SR))


# ── three sounds: pop (appears), click (locks in / counts), whoosh (moves far) ──

def resonator(x, freq, q):
    """Two-pole band-pass (a ringing cavity) — the 'body' of a hollow pop."""
    w = 2 * np.pi * freq / SR
    r = np.exp(-w / (2 * q))
    a1, a2 = -2 * r * np.cos(w), r * r
    g = (1 - r * r) / 2
    y = np.zeros_like(x)
    y1 = y2 = 0.0
    for i in range(len(x)):
        v = g * x[i] - a1 * y1 - a2 * y2
        y[i] = v
        y2, y1 = y1, v
    return y


def pop(pitch=1.0, gain=1.0):
    """A hollow pop: a palm on the mouth of a glass, a racquetball off a wall.
    A tiny burst of air excites a cavity that rings once at a fixed pitch — no slide."""
    sec = 0.09
    n = int(sec * SR)
    burst = np.zeros(n)
    m = int(0.002 * SR)
    burst[:m] = noise(0.002) * np.linspace(1, 0, m)
    f = 640 * pitch
    body = resonator(burst, f, 9) + 0.35 * resonator(burst, f * 2.3, 7)
    body *= np.exp(-np.arange(n) / SR / 0.038)
    edge = np.zeros(n)
    edge[:m] = lowpass(noise(0.002), 3500) * np.linspace(1, 0, m)
    out = body / (np.max(np.abs(body)) or 1) + 0.25 * edge
    return gain * 0.75 * out


def click(pitch=1.0, gain=1.0):
    """Wood on wood: a few short, inharmonic resonances (a wood-block 'tok')."""
    sec = 0.06
    n = int(sec * SR)
    t = np.arange(n) / SR
    f0 = 820 * pitch
    modes = ((1.0, 1.0, 0.022), (1.47, 0.55, 0.014), (2.09, 0.35, 0.009), (2.56, 0.22, 0.006))
    body = sum(g * np.sin(2 * np.pi * f0 * r * t) * np.exp(-t / d) for r, g, d in modes)
    m = int(0.002 * SR)
    contact = np.zeros(n)
    contact[:m] = lowpass(noise(0.002), 5000) * np.linspace(1, 0, m)
    return gain * (0.55 * body + 0.25 * contact)


def whoosh(sec, down=False, gain=1.0):
    """A soft, smooth breath of air: gently filtered noise with a slow swell."""
    t = t_axis(sec)
    p = np.clip(t / sec, 0, 1)
    cut = 350 + 1100 * (1 - p if down else p)
    air = lowpass(lowpass(noise(sec), cut), cut * 1.4)
    swell = (0.5 - 0.5 * np.cos(2 * np.pi * p)) ** 1.2
    return gain * 0.16 * air * swell


def clicks(times_ms, pitch=lambda k, n: 1.0, gain=lambda k, n: 1.0):
    """A run of clicks at the given offsets (ms)."""
    times_ms = list(times_ms)
    end = int((max(times_ms) / 1000 + 0.05) * SR)
    out = np.zeros(end)
    for k, ms in enumerate(times_ms):
        c = click(pitch(k, len(times_ms)), gain(k, len(times_ms)))
        i = int(ms / 1000 * SR)
        out[i:i + len(c)] += c[: max(0, end - i)]
    return out


def decelerating(dur_ms, start_gap=28, end_gap=150):
    """Click times that start close together and spread out, like a fill easing to rest."""
    t, out = 0.0, []
    while t < dur_ms:
        out.append(t)
        t += start_gap + (end_gap - start_gap) * (t / dur_ms) ** 1.5
    return out


def accelerating(dur_ms, start_gap=110, end_gap=22):
    t, out = 0.0, []
    while t < dur_ms:
        out.append(t)
        p = t / dur_ms
        t += start_gap + (end_gap - start_gap) * p
    return out


# Each animation cue maps onto the three sounds (or silence).
def render_cue(c):
    k = c["type"]
    if k == "bloop":                       # something starts: a pop
        if "note" in c:                    # the logo's three arcs, rising
            return pop(1.0 + 0.12 * c["note"], 0.9)
        if c.get("party"):                 # the reset: one big pop, a couple of tiny ones after
            out = np.zeros(int(0.4 * SR))
            for d, p, g in ((0, 1.0, 1.2), (0.09, 1.5, 0.35), (0.17, 1.8, 0.25)):
                x = pop(p, g); i = int(d * SR); out[i:i + len(x)] += x[: len(out) - i]
            return out
        return pop(1.25 if c.get("high") else 1.0)
    if k == "close":                       # something finishes: a click
        return click(1.1 if c.get("high") else 1.0, 0.9)
    if k == "pluck":                       # 14 icons: a rising run of pops
        return pop(0.9 + 0.045 * c["note"], 0.55)
    if k == "settle":                      # meters fill, then settle: a sparse, quiet tightening
        return clicks(decelerating(c["dur"], 70, 240), pitch=lambda i, n: 1 + 0.25 * i / n,
                      gain=lambda i, n: 0.28 * (1 - 0.4 * i / n))
    if k == "whoosh" and not c.get("down"):  # something travels far (zoom in, notification)
        if c.get("fall"):                  # confetti drifting down: the softest, falling breath
            return whoosh(c["dur"] / 1000, down=True, gain=0.45)
        return whoosh(c["dur"] / 1000 + 0.15, gain=0.6 if c.get("soft") else 1.0)
    if k == "drain":                       # the spent meter empties out: a soft, falling breath
        return whoosh(c["dur"] / 1000, down=True, gain=0.7)
    if k == "rise":                        # Claude's meter: clicks speed up to a blur…
        return clicks(accelerating(c["dur"], 120, 14),
                      pitch=lambda i, n: 1 + 0.4 * i / n, gain=lambda i, n: 0.4 + 0.4 * i / n)
    if k == "denied":                      # …and ends on one low, heavy click: out.
        return click(0.55, 1.2)
    if k == "zip":                         # icons fly up to the menu bar
        return whoosh(c["dur"] / 1000, gain=0.8)
    if k == "land":                        # every icon snaps into the bar at once: a thunk
        return click(0.8, 1.15)
    if k == "glide":                       # pace dot: a slow, steady clock
        return clicks(range(0, int(c["dur"]), 275), gain=lambda i, n: 0.35)
    if k == "chord":                       # logo arcs lock in
        return click(0.85, 0.8)
    if k == "chime":                       # orange dot lands: the opening pop again
        return pop(1.0, 1.0)
    return None                            # swell, rattle, ding, zoom-out: silence


def pan(x, p):
    """p in [-1, 1] → equal-power stereo."""
    a = (p + 1) * np.pi / 4
    return np.stack([x * np.cos(a), x * np.sin(a)], axis=1)


def reverb(stereo, mix=0.22):
    out = stereo.copy()
    for ms, g in ((31, .5), (47, .42), (71, .35), (103, .28), (149, .2), (211, .14), (293, .09)):
        d = int(ms / 1000 * SR)
        wet = np.zeros_like(stereo)
        wet[d:] = stereo[:-d] * g
        out += mix * np.stack([wet[:, 0] * 0.9 + wet[:, 1] * 0.1, wet[:, 1] * 0.9 + wet[:, 0] * 0.1], axis=1)
    return out


def main(cue_path, out_path):
    data = json.load(open(cue_path))
    total = data["d"] / 1000 + 0.5
    mix = np.zeros((int(total * SR), 2))

    for c in data["cues"]:
        x = render_cue(c)
        if x is None:
            continue
        p = 0.0
        if c["type"] in ("pluck", "click"):
            p = -0.6 + 1.2 * (c["note"] / 13)
        i = int(c["t"] / 1000 * SR)
        seg = pan(x, p)
        end = min(len(mix), i + len(seg))
        mix[i:end] += seg[: end - i]

    mix = reverb(mix, 0.12)
    peak = np.max(np.abs(mix)) or 1
    mix = mix / peak * 10 ** (-1.5 / 20)
    pcm = (mix * 32767).astype(np.int16)
    with wave.open(out_path, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())
    print("wrote", out_path, f"{total:.1f}s")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
