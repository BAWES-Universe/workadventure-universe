-- Breathing: the circle fills as you breathe in and empties as you breathe out.
local PHASES = {
  { words = "Breathe in", long = 4, from = 0, to = 1, note = 392 },
  { words = "Hold", long = 2, from = 1, to = 1, note = 440 },
  { words = "Breathe out", long = 6, from = 1, to = 0, note = 294 },
}
local phase, into = 1, 0

local function start(p)
  phase, into = p, 0
  tone(PHASES[p].note, 500, 0.2, "soft")
end

function tap() start(1) end

function update(dt)
  awake(true)
  into = into + dt
  if into >= PHASES[phase].long then start(phase % #PHASES + 1) end
end

function draw()
  local p = PHASES[phase]
  local t = math.min(into / p.long, 1)
  t = t * t * (3 - 2 * t)
  local full = p.from + (p.to - p.from) * t
  clear(radial(233, 193, 250, 0x41307f, 0x110c30, 0x241a56))
  circle(233, 233, 128 + 56 * full, clear_by(0x9d8bff, 0.16))
  circle(233, 233, 118 + 36 * full, clear_by(0x9d8bff, 0.26))
  circle(233, 233, 108 + 16 * full, clear_by(0x9d8bff, 0.45))
  local r = 98 + 12 * full
  circle(233, 233, r, radial(211, 208, r * 1.3, 0xe6dfff, 0x8f7bff))
  text(p.words, 233, 233, 0x1d1350, 30)
end
