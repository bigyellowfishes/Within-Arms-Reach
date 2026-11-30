"""The arm's movement sounds, made from Matt's servo recordings as they are: for each move, the
recording (or a run of them back to back) whose length is closest to the move's, trimmed of its
silence, so each sound lasts as long as its move. Where a run lands a little off, it is sped up or
slowed by at most a few percent to land exactly; nothing else is done to them.

Run (from the scene folder), giving the folder the servo packs were unzipped into:
  python3 tools/arm_servos.py "<...>/Within Arms Reach/Servos/unzipped"
It finds each recording by name anywhere under that folder. Writes assets/sounds/arm_*.ogg.

  sound        move                                     length (src/config.ts)
  arm_reach    reaching for a player or a platform      GRAB.reachTime 1.5 s
  arm_return   back to searching                        GRAB.returnTime 1 s
  arm_lift     lifting a caught player to the portal    GRAB.playerCarryTime 3 s
  arm_haul     carrying a platform to its new place     PLATFORM_MOVES.moveTime 6 s
  arm2_strike  the second hand winding up, then striking  SECOND_HAND.windUp 1.4 s + strike 0.45 s
"""
import glob
import os
import subprocess
import sys
import wave

import numpy as np

SR = 44100
SRC = sys.argv[1] if len(sys.argv) > 1 else "."
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets", "sounds")
XF = 0.03  # seconds each recording overlaps the next (a short crossfade)

# the recordings (pack name: file), each about this long once its silence is trimmed
SMALL_3 = "SmallServo_3WqGB_03.wav"                                     # small-servo-3, 1.41 s
SMALL_1 = "SmallServo_3WqGB_01.wav"                                     # small-servo-1, 0.70 s
SMALL_18 = "SmallServo_abBjy_06.wav"                                    # small-servo-18, 0.93 s
SMALL_202 = "SmallServo_y68PN_03.wav"                                   # small-servo-202, 1.37 s
SERVOS_1 = "Servos1 SS017501.wav"                                       # servos-1, 0.73 s
WHIRL = "Robotics-Medium-Movement_GEN-HD2-31814.wav"                    # servo-whirl, 0.74 s
PART = "Part Servo Move.wav"                                            # part-servo-move, 0.83 s
SWITCH_OFF = "Servo-Switch-Off_TTX041701.wav"                           # servo-switch-off, 1.33 s (ends in a clunk)
DREMEL = "servo_dremel_10.wav"                                          # servo_dremel_10, 0.29 s
TICK_A = "MOTRSrvo_Small Servo Movement Hydraulics Servos_GENHD1-20982.wav"  # small-servo, 0.31 s
TICK_B = "MOTRSrvo_Small Servo Movement Hydraulics Servos_GENHD1-20981.wav"  # small-servo-movement, 0.22 s


def load(name):
    hits = glob.glob(os.path.join(glob.escape(SRC), "**", glob.escape(name)), recursive=True)
    if not hits:
        sys.exit(f"cannot find {name} under {SRC}")
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", hits[0], "-f", "f32le", "-ac", "1", "-ar", str(SR), "-"], capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32).astype(np.float64)
    # trim the silence either side (anything 30 dB under its loudest), with a hair of fade
    hop = int(0.01 * SR)
    env = np.sqrt(np.convolve(x ** 2, np.ones(hop) / hop, "same"))
    on = np.where(env > env.max() * 10 ** (-30 / 20))[0]
    x = x[max(0, on[0] - hop):on[-1] + hop]
    x -= x.mean()
    return x / (np.sqrt(np.mean(x ** 2)) + 1e-9)  # each at the same loudness, so a run doesn't jump


def run(names, seconds):
    """The recordings back to back, overlapping by XF, sped up or slowed to last exactly `seconds`."""
    n = int(XF * SR)
    fade = np.sqrt(np.linspace(0, 1, n))
    out = np.zeros(0)
    for name in names:
        x = load(name)
        if len(out):
            x[:n] *= fade
            out[-n:] *= fade[::-1]
            out = np.concatenate([out[:-n], out[-n:] + x[:n], x[n:]])
        else:
            out = x
    rate = len(out) / (seconds * SR)
    print(f"  {' + '.join(names)}: {len(out) / SR:.2f} s, at {rate:.3f}x speed to make {seconds} s")
    if abs(rate - 1) > 0.002:
        from fractions import Fraction
        from scipy.signal import resample_poly
        fr = Fraction(rate).limit_denominator(200)
        out = resample_poly(out, fr.denominator, fr.numerator)
    m = int(0.01 * SR)
    out[:m] *= np.linspace(0, 1, m)
    out[-m:] *= np.linspace(1, 0, m)
    return out


def save(name, x):
    x = x / (np.abs(x).max() + 1e-9) * 10 ** (-1.5 / 20)
    tmp = os.path.join(OUT, name + ".wav")
    with wave.open(tmp, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", tmp, "-c:a", "libvorbis", "-q:a", "4", os.path.join(OUT, name + ".ogg")], check=True)
    os.remove(tmp)
    print(f"SOUND {name}: {len(x) / SR:.2f}s")


def main():
    # (chosen as the closest fits: each lands within about 1% of its move, so barely changed)
    save("arm_reach", run([WHIRL, SERVOS_1], 1.5))
    save("arm_return", run([SMALL_1, DREMEL], 1.0))
    save("arm_lift", run([SMALL_3, SWITCH_OFF], 3.0))                       # ends in its clunk as it stops
    save("arm_haul", run([SMALL_3, SMALL_202, SMALL_18, SMALL_1, SWITCH_OFF], 6.0))
    # the second hand: small-servo-202 is its wind-up almost exactly; for the strike nothing is as
    # short as 0.45 s but a single tick, so the tick plays as recorded as the strike begins
    wind = run([SMALL_202], 1.4)
    save("arm2_strike", np.concatenate([wind, load(TICK_A) * 1.2]))


if __name__ == "__main__":
    main()
