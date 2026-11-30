# Sound sources

Recorded effects licensed from Envato on 30 Nov 2026. Each was trimmed (or cut to a seamless loop),
levelled, made mono and compressed to OGG for the game.

| File | Envato title | Author |
|---|---|---|
| beam_loop.ogg | Weapon Melee Beam Electric Blade Low Arc Buzz Rumble Idle Loop 01 | Ghetty |
| beam_zap.ogg | Small Laser Zap | sonic-boom |
| overheat.ogg | Futuristic Power Down | FxProSound |
| raise.ogg | Battle Game Weapon Aim Rifle Draw Equip Gun Handling 1 | Ghetty |
| lower.ogg | Battle Game Weapon Holster Pistol Disarm Switch Next Gun Handling 1 | Ghetty |
| scope.ogg | Zoom In Lens | Top-Up-Sounds |
| clamp.ogg | Heavy Metal Lock Impact | HollywoodEdge |
| power_up.ogg | Giant Servo Motor Powering Up | prosoundfx |
| power_down.ogg | Robot Shutdown Process | sonic-boom |
| alarm_loop.ogg | Alarm Klaxon 63182 | prosoundfx |
| beep.ogg | Single Short Beep | Cinematic-Sound-Design |
| lab_loop.ogg | Sci-Fi Room Tone | HollywoodEdge |
| engine_loop.ogg | Spaceship Engine Loop | HollywoodEdge |

Synthesised by tools/sounds.py (no licence needed): gun_pistol, gun_rifle, gun_scatter,
gun_launcher, hit.

The arm's moves (arm_reach, arm_return, arm_lift, arm_haul, arm2_strike), made by
tools/arm_servos.py from servo recordings Matt supplied on 30 Nov 2026, used as recorded: for each
move the recording, or run of them back to back, closest to the move's length, trimmed of silence
and sped up or slowed by about 1% at most so it lasts exactly as long as the move.
  arm_reach    servo-whirl, servos-1 (1.5 s)
  arm_return   small-servo-1, servo_dremel_10 (1 s)
  arm_lift     small-servo-3, servo-switch-off (3 s)
  arm_haul     small-servo-3, small-servo-202, small-servo-18, small-servo-1, servo-switch-off (6 s)
  arm2_strike  small-servo-202 (1.4 s), then small-servo (the strike)

Supplied by Matt Wood on 30 Nov 2026, replacing earlier versions: arm_loop, door, explosion,
extract, hit_weak, lose, pickup, portal, servo, shift, wall_loop, win. (arm_loop and servo are no
longer played: the arm's moves have their own sounds now.) Each was made mono, had
silence trimmed from its ends (not the two loops), was levelled to peak at -1.5 dB (door through
a limiter: its slam is clipped in the original) and compressed to OGG.

intro.ogg is the game's own intro music.
