"""More synthesised sounds, kept apart from tools/sounds.py so that script's random numbers (and
so every sound it writes) stay exactly as they were. Uses its building blocks.

Run from the scene folder (needs Python with numpy and scipy, and ffmpeg on the path):
  python3 tools/sounds_extra.py

  arm_loop    the arm's motors while it moves: a heavy hydraulic drive with gear chatter. Loops;
              the scene sets its volume from how fast the arm is moving.
  wall_loop   the wall shifting: platforms grinding round on their rails, with clanks. Loops.
  shift       the wall about to shift: a deep two-note horn and the locks letting go.
  lose        the round lost (contained, or left behind): a heavy impact and a falling minor drone.
  extract     escaped aboard the dropship: a rush of air into a rising, opening chord.
"""
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sounds as S  # noqa: E402  (the building blocks; its own sounds are only made when it is run)
from sounds import N, t, sweep, noise, lowpass, highpass, bandpass, decay, fade, mix, drive, room, struck, looped, save  # noqa: E402

rng = np.random.default_rng(11)


def saw(freq, seconds, detune=0.0):
    """A sawtooth at freq (a number or one per sample), a little out of tune if asked."""
    n = N(seconds)
    f = np.broadcast_to(np.asarray(freq, dtype=float), (n,)) * (1 + detune)
    ph = np.cumsum(f) / S.SR + rng.uniform(0, 1)
    return 2 * (ph % 1.0) - 1


def pad(freqs, seconds, spread=0.004):
    """A thick chord: each note three detuned saws."""
    return sum(saw(f, seconds, -spread) + saw(f, seconds) + saw(f, seconds, spread) for f in freqs) / (3 * len(freqs))


def sweeping_lowpass(x, f0, f1, blocks=64):
    """A low-pass that opens or closes over the sound (done in blocks, cross-faded)."""
    out = np.zeros_like(x)
    edges = np.linspace(0, len(x), blocks + 1).astype(int)
    for i in range(blocks):
        a, b = edges[i], edges[i + 1]
        lo, hi = max(0, a - 2048), min(len(x), b + 2048)
        hz = f0 * (f1 / f0) ** (i / (blocks - 1))
        out[a:b] = lowpass(x[lo:hi], hz)[a - lo:a - lo + (b - a)]
    return out


def circular_room(x, wet, seconds):
    """Hall echo for a loop: the echo running past the end is wrapped round onto the start, so the
    loop has no dip where it joins (the dry sound is made seamless with looped() first)."""
    y = room(x, wet, seconds)
    out = y[: len(x)].copy()
    rest = y[len(x):]
    out[: len(rest)] += rest
    return out


def arm_loop():
    # the pitched parts repeat exactly every 3 s (every frequency a multiple of 1/3 Hz), so only
    # the noisy parts need folding to loop
    seconds = 3.0
    x = t(seconds)
    raw = 2 * ((58 * x) % 1.0) - 1 + 0.6 * (2 * ((87 * x) % 1.0) - 1)
    motor = lowpass(np.tile(raw, 3), 900)[N(seconds):N(seconds) * 2]  # filtered as a run of three, so it has settled
    motor = motor * (0.85 + 0.15 * np.sin(2 * np.pi * 6 * x))
    whine = np.sin(2 * np.pi * 410 * x + 0.8 * np.sin(2 * np.pi * 3 * x)) * 0.12
    chatter = 0.55 + 0.45 * np.sign(np.sin(2 * np.pi * 23 * x))
    gears = looped(bandpass(noise(seconds + 0.4), 500, 2200), 0.4) * chatter * 0.35
    hiss = looped(highpass(noise(seconds + 0.4), 3500), 0.4) * 0.06
    return circular_room(drive(mix(motor, whine, gears, hiss), 1.4), 0.15, 0.7)


def wall_loop():
    seconds = 4.0 + 0.5
    x = t(seconds)
    rumble = lowpass(noise(seconds), 180) * 2.4 * (0.75 + 0.25 * np.sin(2 * np.pi * 1.7 * x))
    drive_hum = lowpass(saw(41, seconds), 500) * 0.45
    scrape = bandpass(noise(seconds), 900, 3200) * (0.35 + 0.65 * np.sin(2 * np.pi * 0.55 * x + 1) ** 4) * 0.22
    clanks = mix(*[(struck([150 + 60 * k, 410 + 90 * k, 870, 1400], 0.6, 0.18, 0.8) * 0.55, at) for k, at in enumerate((0.3, 1.45, 2.2, 3.35))])
    clanks = np.pad(clanks, (0, max(0, N(seconds) - len(clanks))))[: N(seconds)]
    return circular_room(looped(mix(rumble, drive_hum, scrape, clanks), 0.5), 0.25, 1.0)


def shift():
    seconds = 2.2
    x = t(seconds)
    env = np.minimum(1, x / 0.06) * np.minimum(1, np.clip(1.7 - x, 0, None) / 0.25)
    note = np.where(x < 0.8, 1.0, 0.75)                       # a fourth down halfway
    horn = lowpass(drive(pad([55 * note, 82.4 * note, 110 * note], seconds, 0.006), 2.5), 1400) * env
    unlock = mix(struck([310, 720, 1290], 0.35, 0.09), (struck([280, 650, 1180], 0.35, 0.09), 0.18), sweep(110, 40, 0.3, 1.4) * decay(N(0.3), 0.07))
    return room(fade(mix(horn, (unlock * 0.8, 0.05)), r=0.3), 0.32, 1.5)


def lose():
    seconds = 5.0
    x = t(seconds)
    boom = sweep(72, 26, 1.4, 1.6) * decay(N(1.4), 0.55) * 1.6
    crack = lowpass(noise(0.4), 900) * decay(N(0.4), 0.09) * 1.2
    metal = struck([98, 247, 523, 911], 2.0, 0.7, 0.8) * 0.6
    glide = 2 ** (-x / seconds * 1.5 / 12)                    # down a semitone and a half
    drone = pad([73.4 * glide, 87.3 * glide, 110.0 * glide, 146.8 * glide], seconds, 0.005)
    drone = sweeping_lowpass(drone, 2200, 220) * np.minimum(1, x / 0.35) * np.clip((seconds - x) / 2.2, 0, 1) ** 1.5 * 1.8
    whine = np.sin(2 * np.pi * np.cumsum(420 * np.exp(-x / 1.1) + 50) / S.SR) * np.exp(-x / 1.6) * 0.18
    return room(fade(mix(boom, crack, metal, drone, whine), r=0.6), 0.38, 1.6)


def extract():
    seconds = 4.6
    x = t(seconds)
    rush = bandpass(noise(1.3), 250, 4000) * np.sin(np.pi * t(1.3) / 1.3) ** 2 * 0.9
    swell_env = np.minimum(1, ((x - 0.5).clip(0) / 0.7)) * np.clip((seconds - x) / 2.0, 0, 1) ** 1.3
    chord = pad([130.81, 196.0, 261.63, 329.63, 392.0, 587.33], seconds, 0.006)
    chord = sweeping_lowpass(chord, 500, 5200) * swell_env * 0.9
    sparkle = mix(*[(struck([hz, hz * 2.01], 1.4, 0.45, 0.6) * 0.35, 0.9 + 0.13 * k) for k, hz in enumerate((1046.5, 1318.5, 1568.0, 2093.0))])
    landing = sweep(90, 45, 0.5, 1.4) * decay(N(0.5), 0.12) * 0.9
    return room(fade(mix(rush, chord, (sparkle, 0.0), (landing, 0.85)), r=0.8), 0.35, 1.6)


EXTRA = {"arm_loop": arm_loop, "wall_loop": wall_loop, "shift": shift, "lose": lose, "extract": extract}

if __name__ == "__main__":
    for name, make in EXTRA.items():
        save(name, make())
    print("EXTRA SOUNDS DONE")
