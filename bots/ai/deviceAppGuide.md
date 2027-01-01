## Writing an app for the device
One text of Lua 5.5, at most 32 KB. It needs `draw()`. Optional: `update(dt)` before each picture, `tap(x, y)`, `pause()` when the person starts talking to the Brick, `back()` when the app goes on. The glass is round, 466 by 466, middle 233, 233. What matters stays within 215 of the middle. The app has the whole glass: fill it. Swipe up from the bottom edge and the side button always leave, and the app never hears of them. Things to press are at least 76 across.

Angles are degrees, clockwise, 0 at the top. Sizes are in points of the glass. `[ ]` may be left out.

**Colours and fills.** A colour is `0xRRGGBB`. Everywhere a colour is taken, these work too:
| | |
|---|---|
| `clear_by(color, a)` | the colour seen through: a from 0 (not there) to 1 (solid) |
| `linear(x0, y0, c0, x1, y1, c1 [, middle])` | runs from one colour to the other |
| `radial(x, y, r, c0, c1 [, middle])` | from the middle outwards |
Make them inside `draw()`, at most 16 in one picture; after that a run becomes its first colour. A tail or glow that fades out is one shape with a run to `clear_by(color, 0)`, not many pieces side by side.

**Draw** (only inside `draw()`, in this order from back to front, all with smooth edges)
| | |
|---|---|
| `clear(fill)` | the whole glass; always first |
| `rect(x, y, w, h, fill)`, `pill(x, y, w, h, fill)` | x, y is the top left corner |
| `box(x, y, w, h, round, fill [, turn])` | rounded corners; x, y is its middle |
| `circle(x, y, r, fill)`, `ring(x, y, r, color [, width])` | |
| `arc(x, y, r, from, to, color, width [, "flat"])` | round ends unless "flat" |
| `line(x0, y0, x1, y1, color, width)` | round ends |
| `shape({x1,y1, x2,y2, ...}, fill)` | 3 to 32 corners |
| `shadow(x, y, w, h, round, soft, a [, turn])` | a dark soft shadow for a box at the same place; draw it first |
| `text(words, x, y, color, size [, side])` | x, y is its middle, or its "left" or "right" end. size 1 to 4, or its height from 14 to 160; from 30 up it is bold. At most 64 letters. Arabic joins and runs right to left by itself. Latin and Arabic letters, digits and common signs only: emoji are left out, so draw a small picture instead |
| `wide(words, size)` | how wide that text is |
| `pixels(rows, x, y, dot, colors [, turn])` | pixel art: `rows` like `{"..a..", ".aba."}`, `colors` like `{a=0xFF0000}`, a point is empty; x, y is its middle; up to 32 by 32 and 16 colours |
| `brick(x, y, size, face, turn)` | the person's own Brick, in its own colour; x, y is the middle of its body and size how wide that is. Faces: rest open wait happy focus squeeze blink dizzy heavy joy laugh love cross wink |

**Fingers**
| | |
|---|---|
| `touch()` | x, y of the first finger, or nothing |
| `touches()` | how many fingers are down; `finger(i)` gives x, y, id of each. The id stays while that finger is down. Count on one finger: an app must work fully with one, and a second may never be reported (M) |

**Movement**, switched on the first time you call one of them
| | |
|---|---|
| `tilt()` | x, y from -1 to 1; right and down are positive |
| `accel()` | x, y, z in g, with the pull of the earth; lying still, face up: 0, 0, 1 |
| `gyro()` | x, y, z: how fast it turns, degrees a second, up to 2000 |
| `turned()` | x, y, z: degrees turned since the start or since `turned(0)`. z is a spin lying flat on the table |
| `shake()` | true once for each shake |
| `motions()` | how many fast readings came since the last picture, about 200 a second (M); `motion(i)` gives ax, ay, az, gx, gy, gz of each. Use it for swings, throws and knocks, which are over between two pictures |

**Microphone**, only when the app was made with `uses = {"mic"}`
| | |
|---|---|
| `mic(true)`, `mic(false)` | on and off. `mic()` says whether it is on; it can be off for a moment while the person talks to the Brick |
| `loud()` | 0 to 1 |
| `pitch()` | hz, sure (0 to 1); or nothing when there is no clear note. 60 to 1500 hz |
| `band(i)` | 0 to 1, i from 1 (low) to 16 (high) |
| `wave(i)` | -1 to 1, i from 1 to 64: a short piece of the sound, to draw |
| `clap()` | how many claps since the last picture |
| `record(seconds)` | up to 10; `recording()` says seconds so far, or nothing |
| `replay([speed])` | 0.5 to 2; `replaying()`; the recording is gone when the app is left |
The app also hears its own tones and any song the device is playing, so loud, pitch and claps follow the song too: for a tuner or a clap game, show that it wants quiet when `song()` is true. Sound never leaves the device, and there is no way to send anything.

**Sound**
| | |
|---|---|
| `tone(hz, ms [, loud, kind, to])` | loud 0 to 1; kind "soft", "square", "triangle" or "noise"; `to`: slides to that hz. Tones started together sound together: for a tune, start each note when its time comes. Four at once; a fifth takes the place of the oldest. Never louder than the person's own volume |
| `quiet()` | stops them |
| `song()` | true while a song of the device plays; `song_band(i)` its 16 bands, 0 to 1, to move with the music |

**What it knows**
| | |
|---|---|
| `time()` | seconds since the app opened |
| `clock()` | hour, minute, second; nothing when the time is not known |
| `date()` | year, month, day, weekday (1 is Monday); or nothing |
| `battery()` | percent, charging |
| `weather()` | kind, degrees C, daylight; kind is clear clouds rain storm snow fog; or nothing |

**Keep and hold**
| | |
|---|---|
| `save(text)`, `load()` | 4 KB that stays for next time, also after a change to the app |
| `awake(true)` | the screen stays lit, up to 30 minutes without a touch |
| `bright(0..1)` | while the app is open; `bright()` goes back to the person's own |

**Lua:** `math` (with `math.random`), `string` without patterns, `table.insert remove concat unpack sort`, `ipairs pairs next select tonumber tostring type assert error`. Nothing else: no files, no internet, no `require`, `pcall`, `load` or coroutines.

**Limits.** 50 ms for one picture's work, 500 ms to start, 256 KB of memory, 400 drawn things and letters together in one picture (M). What is too much to paint is left out, so draw few large things rather than many small ones. An error ends the app.

**Good apps** use what the device is: round, in a hand, it can be tilted, spun, shaken, knocked, sung to. They move, they answer a touch at once, they make a small sound, and they look finished: a background with depth, one thing large in the middle, few words, and words in the person's language. They work the first time without explaining.
