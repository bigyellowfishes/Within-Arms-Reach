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
  servo       one servo move, modelled on Matt's reference recording (see servo_move).
  arm_reach   the arm reaching out (about 1.5 s): one long, slow servo move.
  arm_return  the arm swinging back (about 1 s): a quicker, lower move.
  arm_lift    lifting a caught player out over the portal (about 3 s): two straining moves.
  arm_haul    carrying a platform to its new place (about 6 s): a run of five moves.
  (The _old_ recipes are the earlier motor sounds, kept but not used.)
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



# ------------------------------------------------------------------ the arm's movements
# One sound for each kind of move the arm makes, each as long as that move (src/config.ts GRAB and
# PLATFORM_MOVES): played as the move starts, a little out of tune each time. Its searching sways
# make no sound.
def motor(freq, seconds, cutoff=(500, 1800), chatter=0.3):
    """A big electric drive: two saws through a filter that opens with the speed, gear chatter
    that runs faster as it spins up."""
    f = np.broadcast_to(np.asarray(freq, dtype=float), (N(seconds),))
    ph = np.cumsum(f) / S.SR
    body = (2 * (ph % 1.0) - 1) + 0.55 * (2 * ((ph * 1.5) % 1.0) - 1) + 0.35 * np.sin(2 * np.pi * ph * 0.5)
    speed = (f - f.min()) / max(1e-6, f.max() - f.min())
    body = sweeping_lowpass(body * (0.6 + 0.4 * speed), cutoff[0], cutoff[1])
    teeth = (np.sin(2 * np.pi * np.cumsum(f / 7.0) / S.SR) > 0.3).astype(float)
    gears = bandpass(noise(seconds), 700, 2400) * (0.3 + 0.7 * teeth) * chatter
    return mix(body, gears)


def envelope(seconds, attack, release):
    x = t(seconds)
    return np.minimum(1, x / attack) * np.clip((seconds - x) / release, 0, 1)


def thunk(level=1.0, pitch=1.0):
    """The joint locking at the end of a move: a low knock and a short ring of steel."""
    return mix(sweep(95 * pitch, 38 * pitch, 0.25, 1.5) * decay(N(0.25), 0.06) * 1.3, struck([180 * pitch, 470 * pitch, 990 * pitch], 0.35, 0.09, 0.7) * 0.5) * level


def _old_arm_reach():
    seconds = 1.6
    x = t(seconds)
    f = 70 + 190 * np.clip(x / 0.9, 0, 1) ** 0.7 - 50 * np.clip((x - 1.15) / 0.4, 0, 1)   # spins up, eases off
    drive_ = motor(f, seconds, (450, 2400), 0.35) * envelope(seconds, 0.05, 0.25)
    hiss = bandpass(noise(seconds), 2200, 6500) * np.exp(-x / 0.25) * 0.6                   # the hydraulics' kick
    kick = mix(struck([120, 310, 660], 0.3, 0.12, 0.7) * 0.6, sweep(110, 45, 0.2, 1.5) * decay(N(0.2), 0.05))
    return room(fade(mix(drive_, hiss, kick, (thunk(0.7), 1.38)), r=0.15), 0.18, 0.9)


def _old_arm_return():
    seconds = 1.15
    x = t(seconds)
    f = 210 - 140 * np.clip(x / 0.9, 0, 1) ** 1.3
    drive_ = motor(f, seconds, (1600, 400), 0.25) * envelope(seconds, 0.04, 0.3) * 0.8
    sigh = bandpass(noise(seconds), 1500, 4500) * np.clip((x - 0.75) / 0.1, 0, 1) * np.exp(-np.clip(x - 0.85, 0, None) / 0.15) * 0.35
    return room(fade(mix(drive_, sigh, (thunk(0.8, 0.85), 0.92)), r=0.12), 0.2, 1.0)


def _old_arm_lift():
    seconds = 3.2
    x = t(seconds)
    f = 52 + 28 * np.clip(x / 2.4, 0, 1) + 4 * np.sin(2 * np.pi * 6.5 * x) * np.clip(x / 0.6, 0, 1)   # straining, wobbling
    drive_ = motor(f, seconds, (350, 1100), 0.25) * envelope(seconds, 0.12, 0.45)
    groan = bandpass(noise(seconds), 110, 480) * (0.55 + 0.45 * np.sin(2 * np.pi * 0.8 * x + np.sin(2 * np.pi * 0.3 * x) * 2)) * envelope(seconds, 0.3, 0.5) * 1.4
    creaks = mix(*[(struck([1200 + 300 * k, 2650 + 200 * k], 0.25, 0.05, 0.6) * 0.25, at) for k, at in enumerate((0.6, 1.4, 2.1))])
    creaks = np.pad(creaks, (0, max(0, N(seconds) - len(creaks))))[: N(seconds)]
    return room(fade(mix(drive_, groan, creaks, (thunk(0.6, 0.9), 2.95)), r=0.25), 0.25, 1.2)


def _old_arm_haul():
    seconds = 6.2
    x = t(seconds)
    f = 46 + 20 * np.clip(x / 1.2, 0, 1) - 14 * np.clip((x - 5.0) / 1.0, 0, 1) + 2.5 * np.sin(2 * np.pi * 0.7 * x)
    drive_ = motor(f, seconds, (300, 900), 0.3) * envelope(seconds, 0.4, 0.8)
    rumble = lowpass(noise(seconds), 160) * 1.8 * envelope(seconds, 0.6, 1.0)
    clunks = mix(*[(thunk(0.35, 1.2 + 0.1 * (k % 3)), at) for k, at in enumerate(np.arange(0.9, 5.6, 0.85))])
    clunks = np.pad(clunks, (0, max(0, N(seconds) - len(clunks))))[: N(seconds)]
    return room(fade(mix(drive_, rumble, clunks, (thunk(0.8, 0.8), 5.85)), r=0.3), 0.25, 1.3)


# ------------------------------------------------------------------ the servo (after Matt's reference)
# Modelled on the servo recording Matt supplied (30 Nov 2026), feature by feature: a harmonic motor
# tone that falls (about 135 to 80 Hz) with a click as it engages and a hiss building under it;
# then a second drive that rises (150 to 210 Hz) with a narrow gear whine sweeping up from 2 to
# 2.8 kHz; two clacks as it stops; and a short metal ring. `stretch` slows the motion (the clicks
# stay short), `pitch` raises or lowers all of it.
def servo_move(stretch=1.0, pitch=1.0, seed=0):
    r = np.random.default_rng(100 + seed)
    k = stretch
    def gear_tone(f0, f1, seconds, tonal=0.45):
        """A drive at a falling or rising speed: some clean harmonics, mostly noise chopped at
        the shaft's rate (the gear teeth), so it buzzes like a motor and not like a synth."""
        n = N(seconds)
        f = (f0 + (f1 - f0) * np.linspace(0, 1, n)) * pitch
        ph = 2 * np.pi * np.cumsum(f) / S.SR
        harm = sum(np.sin(h * ph + r.uniform(0, 6.28)) / h ** 1.5 for h in range(1, 7))
        teeth = (0.5 + 0.5 * np.sin(ph)) ** 3
        chop = lowpass(bandpass(r.standard_normal(n), 200 * pitch, 3500 * pitch), 2500 * pitch) * teeth * 1.3
        return harm * tonal + chop
    def sweeps(seconds, pairs, level):
        """High gear-whine lines gliding from f0 to f1 (Hz) across the move."""
        n = N(seconds)
        x = np.linspace(0, 1, n)
        return sum(np.sin(2 * np.pi * np.cumsum((a + (b - a) * x) * pitch) / S.SR) for a, b in pairs) * np.sin(np.pi * x) * level
    def click(level=1.0, hz=900, ring=0.03):
        n = N(0.08)
        burst = highpass(r.standard_normal(n), 2500) * np.exp(-np.arange(n) / S.SR / 0.005) * 1.8
        body = bandpass(r.standard_normal(n), hz * 0.8 * pitch, hz * 1.3 * pitch) * np.exp(-np.arange(n) / S.SR / ring) * 1.4
        return (burst + body) * level
    a_len = 0.29 * k
    motor_a = gear_tone(135, 80, a_len) * envelope(a_len, 0.01, 0.06 * k) * 0.8
    b_len = 0.16 * k
    x = np.linspace(0, 1, N(b_len))
    motor_b = gear_tone(150, 210, b_len, 0.35) * envelope(b_len, 0.02, 0.03) * (0.8 + 0.4 * x)
    whine_f = (2000 + 800 * x ** 1.3) * pitch
    whine = (np.sin(2 * np.pi * np.cumsum(whine_f) / S.SR) + 0.3 * np.sin(4 * np.pi * np.cumsum(whine_f) / S.SR)) * (0.25 + 0.75 * x) * envelope(b_len, 0.02, 0.02) * 0.4
    t_b = a_len + 0.01 * k
    t_stop = t_b + b_len + 0.01
    body_len = t_stop + 0.12
    floor = lowpass(bandpass(noise(body_len), 300, 9000), 4000) * envelope(body_len, 0.01, 0.12) * 0.12   # the mechanism's own rattle
    lines = sweeps(0.36 * k, [(11000, 3200), (8800, 2600), (6400, 2100)], 0.09)
    ring = struck([150 * pitch, 520 * pitch, 780 * pitch, 1170 * pitch, 1680 * pitch], 0.22, 0.07, 0.8) * 0.4
    out = mix(motor_a, floor, (lines, 0.1 * k), (click(0.8, 700), 0.07 * k),
              (motor_b, t_b), (whine, t_b),
              (click(0.65, 950, 0.04), t_stop), (click(0.55, 1150, 0.03), t_stop + 0.07), (ring, t_stop + 0.09))
    return fade(lowpass(out, 14000), 0.003, 0.03)


def servo_chain(parts):
    """Several servo moves one after another: (stretch, pitch, start in seconds)."""
    return mix(*[(servo_move(st, pi, i), at) for i, (st, pi, at) in enumerate(parts)])


def servo():
    return room(servo_move(1.0, 1.0), 0.12, 0.6)


def arm_reach():
    # a reach of 1.5 s: one long, slow servo move, a touch low
    return room(servo_move(2.1, 0.92, 1), 0.15, 0.8)


def arm_return():
    # back in a second: a quicker move, lower
    return room(servo_move(1.35, 0.82, 2), 0.15, 0.8)


def arm_lift():
    # lifting a player for 3 s: two straining moves, the second lower and longer
    return room(servo_chain([(1.9, 0.78, 0.0), (2.3, 0.7, 1.25)]), 0.18, 0.9)


def arm_haul():
    # carrying a platform for 6 s: a run of moves, each pitched a little differently
    return room(servo_chain([(2.0, 0.72, 0.0), (1.8, 0.8, 1.3), (2.2, 0.7, 2.5), (1.7, 0.78, 3.85), (2.3, 0.68, 4.95)]), 0.18, 0.9)

EXTRA = {"arm_loop": arm_loop, "wall_loop": wall_loop, "shift": shift, "lose": lose, "extract": extract,
         "arm_reach": arm_reach, "arm_return": arm_return, "arm_lift": arm_lift, "arm_haul": arm_haul, "servo": servo}

# Supplied recordings (assets/sounds/SOURCES.md) have since replaced all of these, so they are not
# written any more; the recipes stay here in case one is wanted back.
REPLACED = {"arm_loop", "wall_loop", "shift", "lose", "extract", "servo",
            "arm_reach", "arm_return", "arm_lift", "arm_haul"}  # the arm_* now come from Matt's servo recordings (SOURCES.md)  # servo: the recipe the arm_* sounds are built from; Matt's own servo.ogg stays

if __name__ == "__main__":
    for name, make in EXTRA.items():
        if name not in REPLACED:
            save(name, make())
    print("EXTRA SOUNDS DONE")
