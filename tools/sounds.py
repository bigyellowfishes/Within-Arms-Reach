"""The game's synthesised sounds: the guns, the hits and the gun pickup (no samples, so nothing to license). The
rest are recordings, licensed from Envato (assets/sounds/SOURCES.md), and RECORDED below keeps
this script from writing over them.

Run from the scene folder (needs Python with numpy and scipy, and ffmpeg on the path):
  python3 tools/sounds.py

Writes assets/sounds/*.ogg, mono, 44.1 kHz. src/sound.ts lists the same names and says how loud
each is played. The sounds that loop (the beam, the alarm, the lab's hum) are built so their end
runs straight into their beginning, and they are OGG because that format loops without a gap.

How they are made: sine sweeps for the energy weapons' "voices", filtered noise for blasts, air
and machinery, stacks of out-of-tune partials for struck metal, and a little synthetic room
echo so everything sits in the same big hall.
"""
import math
import os
import subprocess
import sys
import wave

import numpy as np
from scipy import signal

SR = 44100
OUT = os.path.join(os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else "."), "assets", "sounds")
rng = np.random.default_rng(7)          # the same sounds every run


# ------------------------------------------------------------------ building blocks
def N(seconds):
    """Samples in this many seconds."""
    return int(round(seconds * SR))


def t(seconds):
    return np.arange(N(seconds)) / SR


def sweep(f0, f1, seconds, curve=1.0, shape="sine"):
    """A tone gliding from f0 to f1 Hz. curve > 1 drops fast at first, then settles."""
    x = np.linspace(0, 1, N(seconds), endpoint=False)
    f = f1 + (f0 - f1) * (1 - x) ** curve
    ph = 2 * np.pi * np.cumsum(f) / SR
    if shape == "saw":
        return 2 * ((ph / (2 * np.pi)) % 1) - 1
    if shape == "square":
        return np.sign(np.sin(ph))
    return np.sin(ph)


def noise(seconds):
    return rng.standard_normal(N(seconds))


def lowpass(x, hz, order=2):
    return signal.sosfilt(signal.butter(order, min(hz, SR * 0.45), "low", fs=SR, output="sos"), x)


def highpass(x, hz, order=2):
    return signal.sosfilt(signal.butter(order, hz, "high", fs=SR, output="sos"), x)


def bandpass(x, lo, hi, order=2):
    return signal.sosfilt(signal.butter(order, [lo, min(hi, SR * 0.45)], "band", fs=SR, output="sos"), x)


def decay(n, seconds, attack=0.002):
    """An envelope: up in `attack` seconds, then dying away with a time constant of `seconds`."""
    x = np.arange(n) / SR
    return np.minimum(1, x / max(attack, 1e-5)) * np.exp(-x / seconds)


def fade(x, a=0.003, r=0.02):
    n = len(x)
    e = np.ones(n)
    na, nr = min(n, N(a)), min(n, N(r))
    if na:
        e[:na] = np.linspace(0, 1, na)
    if nr:
        e[-nr:] *= np.linspace(1, 0, nr)
    return x * e


def mix(*parts):
    """Add sounds together. Each part is a sound, or (sound, start in seconds)."""
    items = [(p, 0.0) if not isinstance(p, tuple) else p for p in parts]
    n = max(len(x) + N(at) for x, at in items)
    out = np.zeros(n)
    for x, at in items:
        k = N(at)
        out[k:k + len(x)] += x
    return out


def drive(x, amount=2.0):
    return np.tanh(x * amount) / np.tanh(amount)


_ROOM = None


def room(x, wet=0.18, seconds=0.9):
    """A big hard hall: the sound, plus itself smeared through a burst of dying noise."""
    global _ROOM
    if _ROOM is None:
        n = N(1.6)
        ir = np.random.default_rng(3).standard_normal(n) * np.exp(-np.arange(n) / SR / 0.32)
        ir[: N(0.012)] = 0                                    # a gap before the first echo
        _ROOM = lowpass(highpass(ir, 180), 5200)
        _ROOM /= np.sqrt(np.sum(_ROOM ** 2))
    ir = _ROOM[: N(seconds)] * np.exp(-np.arange(N(seconds)) / SR / (seconds * 0.28))
    tail = signal.fftconvolve(x, ir)
    return mix(x, tail * wet)


def struck(freqs, seconds, ring=0.25, bright=1.0):
    """Struck metal: partials that are not in tune with each other, the high ones dying first."""
    n = N(seconds)
    x = np.arange(n) / SR
    out = np.zeros(n)
    for k, f in enumerate(freqs):
        out += np.sin(2 * np.pi * f * x + rng.uniform(0, 6.28)) * np.exp(-x / (ring / (1 + 0.55 * k))) * bright ** k / (1 + 0.35 * k)
    return out


def looped(x, overlap=0.08):
    """Make a sound loop: its last `overlap` seconds are folded into its start, so end meets beginning."""
    n = N(overlap)
    body, tail = x[:-n].copy(), x[-n:]
    w = np.linspace(0, 1, n)
    body[:n] = body[:n] * np.sqrt(w) + tail * np.sqrt(1 - w)
    return body


def save(name, x, peak=0.80):
    x = np.asarray(x, dtype=np.float64)
    x = x - np.mean(x)
    x = x / (np.max(np.abs(x)) + 1e-9) * peak
    os.makedirs(OUT, exist_ok=True)
    tmp = os.path.join(OUT, name + ".wav")
    with wave.open(tmp, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())
    out = os.path.join(OUT, name + ".ogg")
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", tmp, "-c:a", "libvorbis", "-q:a", "4", out], check=True)
    os.remove(tmp)
    print(f"SOUND {name}: {len(x) / SR:.2f}s {os.path.getsize(out) / 1024:.0f} KB")


# ------------------------------------------------------------------ the guns
def gun_pistol():
    """A pulse bolt: a quick falling "pew" with a hard click in front and a thump underneath."""
    voice = sweep(2300, 380, 0.16, 2.2) * decay(N(0.16), 0.045)
    edge = sweep(4600, 900, 0.07, 2.5, "saw") * decay(N(0.07), 0.018) * 0.35
    click = highpass(noise(0.03), 2500) * decay(N(0.03), 0.004) * 0.9
    thump = sweep(170, 55, 0.12, 1.5) * decay(N(0.12), 0.035) * 0.9
    return room(fade(drive(mix(voice, edge, click, thump), 1.6)), 0.16, 0.7)


def gun_rifle():
    """Shorter and drier than the pistol: it has to sound right eleven times a second."""
    voice = sweep(1700, 520, 0.075, 2.0) * decay(N(0.075), 0.022)
    snap = bandpass(noise(0.05), 1800, 9000) * decay(N(0.05), 0.009) * 0.9
    thump = sweep(210, 80, 0.07, 1.5) * decay(N(0.07), 0.022) * 0.8
    return room(fade(drive(mix(voice, snap, thump), 1.8)), 0.10, 0.35)


def gun_scatter():
    """A wide, dirty blast, then the fore-end racked back and home (the animation does the same)."""
    n = N(0.42)
    blast = noise(0.42)
    cut = 6500 * np.exp(-np.arange(n) / SR / 0.07) + 350                   # the hiss closes down as it dies
    out = np.zeros(n)
    for a in range(0, n, 512):                                             # a filter that changes as it goes
        out[a:a + 512] = lowpass(blast, float(cut[a]))[a:a + 512]
    blast = out * decay(n, 0.11)
    boom = sweep(130, 38, 0.3, 1.6) * decay(N(0.3), 0.09) * 1.3
    crack = sweep(3000, 500, 0.05, 2.5, "saw") * decay(N(0.05), 0.012) * 0.4
    shot = drive(mix(blast, boom, crack), 2.2)

    def clack(hz, seconds, level):
        return mix(bandpass(noise(seconds), hz * 0.6, hz * 1.9) * decay(N(seconds), seconds * 0.28), struck([hz, hz * 1.52, hz * 2.31], seconds, 0.03) * 0.5) * level

    rack = mix((clack(900, 0.07, 0.55), 0.30), (clack(1500, 0.05, 0.4), 0.415), (clack(1150, 0.08, 0.7), 0.575))
    return room(fade(mix(shot, rack * 0.5)), 0.20, 0.9)


def gun_launcher():
    """A charge leaving the tube: a deep cough, and the rush of it going."""
    n = N(0.9)
    cough = sweep(240, 42, 0.5, 1.8) * decay(N(0.5), 0.13) * 1.4
    rush = bandpass(noise(0.9), 300, 3800) * (np.exp(-np.arange(n) / SR / 0.22)) * np.minimum(1, np.arange(n) / SR / 0.02)
    whine = sweep(900, 2600, 0.5, 0.7) * decay(N(0.5), 0.16) * 0.22
    pop = highpass(noise(0.04), 1500) * decay(N(0.04), 0.006)
    return room(fade(drive(mix(cough, rush * 0.9, whine, pop), 1.7)), 0.24, 1.2)


def explosion():
    """The charge landing: a flat crack, a long rumble rolling round the hall, bits falling."""
    n = N(1.9)
    crack = highpass(noise(0.06), 900) * decay(N(0.06), 0.010) * 1.2
    body = lowpass(noise(1.9), 900) * decay(n, 0.33, 0.004) * 1.6
    sub = sweep(95, 28, 1.2, 1.4) * decay(N(1.2), 0.34) * 1.5
    grit = bandpass(noise(1.9), 1500, 6000) * decay(n, 0.5) * (rng.random(n) > 0.9993).astype(float)
    grit = signal.fftconvolve(grit, np.exp(-np.arange(400) / 40.0))[:n] * 0.5
    return room(fade(drive(mix(crack, body, sub, (grit, 0.12)), 1.9), r=0.2), 0.34, 1.5)


def beam_loop():
    """The cutter running: a hard electric buzz with a slow throb, and the sizzle of the air."""
    seconds = 2.0 + 0.08
    x = t(seconds)
    buzz = sum(np.sin(2 * np.pi * 110 * k * x + 0.6 * np.sin(2 * np.pi * 7.5 * x)) / k for k in range(1, 14))    # every part repeats in half a second
    throb = 0.78 + 0.22 * np.sin(2 * np.pi * 3.0 * x)
    sizzle = highpass(noise(seconds), 3800) * (0.55 + 0.45 * np.sin(2 * np.pi * 15 * x)) * 0.5
    hum = np.sin(2 * np.pi * 55 * x) * 0.6
    return looped(drive(mix(buzz * 0.5 * throb, sizzle, hum), 1.5), 0.08)


def beam_zap():
    """Somebody else's beam, heard as a short burst."""
    n = N(0.3)
    x = np.arange(n) / SR
    buzz = sum(np.sin(2 * np.pi * 110 * k * x) / k for k in range(1, 12)) * 0.5
    sizzle = highpass(noise(0.3), 3500) * 0.5
    return fade(drive(mix(buzz, sizzle), 1.5) * np.exp(-x / 0.25), 0.01, 0.08)


# ------------------------------------------------------------------ hits, heat and handling
def hit():
    """A bolt landing on armour: a hit marker. A crisp, punchy tick: a bright snap of noise over a
    short low knock and a thump underneath, all over in a few hundredths of a second. Pitched well
    down from the usual hit marker, so it sits with the arm's weight rather than chirping."""
    # (the old tick's random draws, still taken, so every sound after this one comes out as before)
    struck([1250, 1930, 2710], 0.09, 0.022)
    noise(0.02)
    own = np.random.default_rng(23)
    n = N(0.085)
    x = np.arange(n) / SR
    ramp = np.minimum(1, x / 0.006)                                   # in over six thousandths of a second
    knock = (np.sin(2 * np.pi * 245 * x) + 0.7 * np.sin(2 * np.pi * 163 * x + 1.1)) * ramp * np.exp(-x / 0.014)
    thump = sweep(150, 62, 0.085, 2.0) * np.minimum(1, x / 0.003) * np.exp(-x / 0.022)
    snap = bandpass(own.standard_normal(n), 1800, 6500, 2) * np.minimum(1, x / 0.002) * np.exp(-x / 0.006)
    tick = highpass(own.standard_normal(n), 2500) * np.minimum(1, x / 0.0005) * np.exp(-x / 0.0015)
    body = bandpass(own.standard_normal(n), 330, 1400, 2) * ramp * np.exp(-x / 0.010)  # the crack of it, between
    return fade(drive(mix(knock * 0.45, thump * 0.22, body * 1.6, snap * 2.4, tick * 0.9), 1.6), 0.0005, 0.015)


def hit_weak():
    """A bolt landing on one of the hand's cores: a bright ring, so you know to keep doing that."""
    return room(fade(mix(struck([2100, 3170, 4230, 5640], 0.38, 0.11, 0.9), sweep(5200, 2600, 0.05, 2.0) * decay(N(0.05), 0.012) * 0.3)), 0.12, 0.5)


def overheat():
    """The gun locking: a dying whine and steam."""
    n = N(1.0)
    steam = highpass(noise(1.0), 2600) * decay(n, 0.3, 0.01)
    whine = sweep(1900, 240, 0.6, 1.3) * decay(N(0.6), 0.22) * 0.5
    clunk = struck([420, 1010], 0.08, 0.02) * 0.6
    return fade(mix(steam, whine, clunk), r=0.1)


def pickup():
    """Taking a gun: a quick rising two-step chirp, bright and friendly."""
    a = sweep(520, 880, 0.09, 0.6) * decay(N(0.09), 0.06)
    b = sweep(880, 1560, 0.16, 0.6) * decay(N(0.16), 0.07)
    shine = struck([2640, 3960, 5280], 0.3, 0.09) * 0.25
    handle = bandpass(noise(0.05), 500, 2500) * decay(N(0.05), 0.012) * 0.5
    return room(fade(mix(handle, a, (b, 0.075), (shine, 0.08))), 0.14, 0.6)


def raise_gun():
    """The gun coming up: cloth, then two metal clicks as it settles."""
    cloth = bandpass(noise(0.16), 400, 3000) * np.hanning(N(0.16)) * 0.35
    c1 = struck([1500, 2420, 3310], 0.05, 0.012) * 0.7
    c2 = struck([980, 1730, 2900], 0.07, 0.018)
    return fade(mix(cloth, (c1, 0.13), (c2, 0.20)))


def lower_gun():
    cloth = bandpass(noise(0.2), 300, 2200) * np.hanning(N(0.2)) * 0.4
    c = struck([760, 1320], 0.06, 0.015) * 0.6
    return fade(mix(cloth, (c, 0.05)))


def scope_in():
    """The eye going to the scope: a soft zip and a click."""
    n = N(0.14)
    zipper = bandpass(noise(0.14), 900, 6000) * np.hanning(n) * (0.4 + 0.6 * np.linspace(0, 1, n)) * 0.5
    return fade(mix(zipper, (struck([2300, 3400], 0.04, 0.01) * 0.5, 0.11)))


# ------------------------------------------------------------------ the arm
def alarm_loop():
    """It has seen someone: a two-note klaxon, harsh, running until it lets go."""
    seconds = 1.0 + 0.06
    x = t(seconds)
    note = np.where((x % 1.0) < 0.5, 620.0, 465.0)
    ph = 2 * np.pi * np.cumsum(note) / SR
    horn = lowpass(drive(np.sin(ph) + 0.5 * np.sin(2 * ph) + 0.33 * np.sin(3 * ph), 3.0), 3600)
    gate = np.minimum(1, np.minimum((x % 0.5) / 0.02, (0.5 - (x % 0.5)) / 0.05))
    return looped(horn * gate, 0.06)


def servo():
    """The arm reaching: big motors winding up."""
    n = N(1.3)
    whine = lowpass(sweep(70, 250, 1.3, 0.6, "saw"), 1800) * np.minimum(1, np.arange(n) / SR / 0.15)
    gears = bandpass(noise(1.3), 600, 2400) * (0.5 + 0.5 * np.sin(2 * np.pi * 38 * t(1.3))) * 0.3
    return room(fade(mix(whine, gears) * np.minimum(1, (1.3 - t(1.3)) / 0.35), r=0.3), 0.2, 1.0)


def clamp():
    """The hand shutting: tons of steel meeting."""
    clang = struck([196, 541, 1058, 1744, 2630], 1.2, 0.5, 0.85)
    bite = highpass(noise(0.05), 700) * decay(N(0.05), 0.008)
    thud = sweep(120, 40, 0.3, 1.5) * decay(N(0.3), 0.08) * 1.4
    return room(fade(drive(mix(clang * 0.7, bite, thud), 1.6), r=0.2), 0.3, 1.4)


def power_down():
    """Beaten: the motors run down, the arm groans as it folds, and it comes to rest with a boom."""
    n = N(4.4)
    x = np.arange(n) / SR
    f = 40 + 300 * np.exp(-x / 1.1)
    run = lowpass(np.sin(2 * np.pi * np.cumsum(f) / SR) + 0.4 * np.sin(4 * np.pi * np.cumsum(f) / SR), 1500) * np.exp(-x / 2.6)
    groan = bandpass(noise(4.4), 90, 520, 2) * (0.5 + 0.5 * np.sin(2 * np.pi * 0.9 * x + np.sin(2 * np.pi * 0.37 * x) * 3)) * np.minimum(1, x / 0.6) * np.minimum(1, (3.7 - x).clip(0) / 0.5) * 1.6
    sparks = highpass(noise(4.4), 4000) * (rng.random(n) > 0.9996).astype(float)
    sparks = signal.fftconvolve(sparks, np.exp(-np.arange(900) / 120.0))[:n] * np.exp(-x / 1.8)
    rest = mix(sweep(85, 30, 0.6, 1.4) * decay(N(0.6), 0.18) * 1.6, struck([147, 392, 811], 0.7, 0.3) * 0.5)
    return room(fade(mix(run, groan, sparks * 0.6, (rest, 3.55)), r=0.3), 0.3, 1.5)


def power_up():
    """A new round: the arm powering back up."""
    n = N(1.9)
    x = np.arange(n) / SR
    f = 45 + 290 * (1 - np.exp(-x / 0.55))
    run = lowpass(np.sin(2 * np.pi * np.cumsum(f) / SR) + 0.35 * np.sin(4 * np.pi * np.cumsum(f) / SR), 1800) * np.minimum(1, x / 0.1) * np.minimum(1, (1.9 - x) / 0.5)
    ready = struck([880, 1320, 1760], 0.5, 0.16) * 0.5
    return room(fade(mix(run, (ready, 1.35)), r=0.2), 0.2, 1.0)


# ------------------------------------------------------------------ the round
def beep():
    """The countdown's last seconds."""
    return fade(np.sin(2 * np.pi * 880 * t(0.12)) + 0.3 * np.sin(2 * np.pi * 1760 * t(0.12)), 0.004, 0.03)


def door():
    """The blast door: a buzzer, locks letting go, then three and a half seconds of heavy steel on its rails."""
    buzz = lowpass(drive(np.sin(2 * np.pi * 330 * t(0.55)) + np.sin(2 * np.pi * 247 * t(0.55)), 4.0), 2500) * 0.5
    unlock = mix(struck([310, 720, 1290], 0.3, 0.08), sweep(100, 45, 0.2, 1.4) * decay(N(0.2), 0.06))
    n = N(3.5)
    x = np.arange(n) / SR
    rumble = lowpass(noise(3.5), 240) * 2.2 * (0.7 + 0.3 * np.sin(2 * np.pi * 5.5 * x))
    motor = lowpass(sweep(48, 62, 3.5, 0.5, "saw"), 700) * 0.5
    scrape = bandpass(noise(3.5), 700, 2600) * (0.5 + 0.5 * np.sin(2 * np.pi * 0.7 * x) ** 2) * 0.16
    slide = mix(rumble, motor, scrape) * np.minimum(1, x / 0.25) * np.minimum(1, (3.5 - x) / 0.15)
    stop = mix(struck([165, 440, 930], 0.9, 0.3), sweep(90, 35, 0.4, 1.4) * decay(N(0.4), 0.1) * 1.3)
    return room(fade(mix(buzz, (unlock, 0.6), (slide, 0.75), (stop, 4.2)), r=0.2), 0.26, 1.4)


def win():
    """The arm is destroyed: four rising notes over a held chord."""
    def note(hz, seconds, level=1.0):
        x = t(seconds)
        tone = sum(np.sin(2 * np.pi * hz * k * x) / k ** 1.4 for k in range(1, 7))
        return tone * decay(len(x), seconds * 0.35, 0.008) * level

    seq = [(261.63, 0.0), (329.63, 0.16), (392.0, 0.32), (523.25, 0.48)]
    arp = mix(*[(note(hz, 1.6), at) for hz, at in seq])
    x = t(2.8)
    chord = sum(np.sin(2 * np.pi * hz * x) for hz in (130.81, 196.0, 261.63, 329.63, 392.0)) * np.minimum(1, x / 0.5) * np.exp(-x / 1.4) * 0.22
    return room(fade(mix(arp, (chord, 0.48)), r=0.5), 0.3, 1.5)


def portal():
    """Thrown into the portal and spat back out: a rush that turns inside out."""
    n = N(0.9)
    x = np.arange(n) / SR
    rush = bandpass(noise(0.9), 250, 5000) * np.sin(np.pi * x / 0.9) ** 2
    warp = np.sin(2 * np.pi * np.cumsum(180 + 900 * np.sin(np.pi * x / 0.9) ** 2) / SR) * np.sin(np.pi * x / 0.9) * 0.5
    return room(fade(mix(rush, warp)), 0.25, 1.0)


def lab_loop():
    """The room itself: air handling and distant plant. Quiet, and it never draws attention to its loop."""
    seconds = 12.0 + 1.5
    x = t(seconds)
    hum = sum(a * np.sin(2 * np.pi * f * x + p) for f, a, p in ((55.0, 1.0, 0.0), (82.5, 0.5, 1.0), (110.25, 0.3, 2.0), (165.5, 0.12, 0.5)))
    air = lowpass(highpass(noise(seconds), 120), 1400) * (0.75 + 0.25 * np.sin(2 * np.pi * x / 6.0)) * 0.9
    tick = bandpass(noise(seconds), 2000, 5000) * (rng.random(len(x)) > 0.99996).astype(float)
    tick = signal.fftconvolve(tick, np.exp(-np.arange(2500) / 500.0))[: len(x)] * 0.5
    return looped(mix(hum * 0.5, air, tick), 1.5)


def engine_loop():
    """The dropship's ducted fans at idle on the pad: a turbine whine over a deep rotor thrum and
    rushing air. Loops; the scene raises its volume as the ship lifts off."""
    seconds = 6.0 + 1.0
    x = t(seconds)
    thrum = sum(a * np.sin(2 * np.pi * f * x + p) for f, a, p in ((41.0, 1.0, 0.0), (82.0, 0.55, 0.7), (123.0, 0.3, 1.9)))
    thrum *= 0.75 + 0.25 * np.sin(2 * np.pi * 9.0 * x) ** 2          # the blades chopping the air
    whine = sum(a * np.sin(2 * np.pi * f * x * (1 + 0.002 * np.sin(2 * np.pi * 0.3 * x))) for f, a in ((1870.0, 0.16), (2805.0, 0.07), (3740.0, 0.035)))
    air = lowpass(highpass(noise(seconds), 90), 2600) * 0.9
    return looped(room(mix(thrum * 0.55, whine, air), 0.15, 0.8), 1.0)


SOUNDS = {
    "gun_pistol": gun_pistol, "gun_rifle": gun_rifle, "gun_scatter": gun_scatter, "gun_launcher": gun_launcher,
    "explosion": explosion, "beam_loop": beam_loop, "beam_zap": beam_zap,
    "hit": hit, "hit_weak": hit_weak, "overheat": overheat, "pickup": pickup,
    "raise": raise_gun, "lower": lower_gun, "scope": scope_in,
    "alarm_loop": alarm_loop, "servo": servo, "clamp": clamp, "power_down": power_down, "power_up": power_up,
    "beep": beep, "door": door, "win": win, "portal": portal, "lab_loop": lab_loop,
    "engine_loop": engine_loop,
}

# Recorded sounds (licensed from Envato, or supplied: assets/sounds/SOURCES.md) have replaced these, so they are
# not written here any more. Each is still made, and thrown away, so that the random numbers the
# others draw stay as they were and every sound still written comes out exactly as before.
RECORDED = {
    "beam_loop", "beam_zap", "explosion", "overheat", "raise", "lower", "scope",
    "alarm_loop", "servo", "clamp", "power_down", "power_up", "beep", "door", "win", "portal",
    "lab_loop", "engine_loop",
    "pickup", "hit_weak",  # supplied by Matt, 30 Nov 2026 (assets/sounds/SOURCES.md)
}

if __name__ == "__main__":
    for name, make in SOUNDS.items():
        x = make()
        if name not in RECORDED:
            save(name, x)
    print("SOUNDS DONE")
