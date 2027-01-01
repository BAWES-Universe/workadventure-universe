-- Tuner: play or sing one note; the needle says how near it is.
local NAMES = { "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B" }
local name, cents, hz = nil, 0, 0
local needle, quiet_for, was_in = 0, 9, false

mic(true)

function update(dt)
  awake(true)
  local f, sure
  if not song() then f, sure = pitch() end
  if f and sure > 0.6 then
    local n = 69 + 12 * math.log(f / 440, 2)
    local near = math.floor(n + 0.5)
    name, cents, hz = NAMES[near % 12 + 1], (n - near) * 100, f
    quiet_for = 0
  else
    quiet_for = quiet_for + dt
    if quiet_for > 1.5 then name = nil end
  end
  local to = name and math.max(-50, math.min(50, cents)) * 1.2 or 0
  needle = needle + (to - needle) * math.min(1, dt * 12)
  local in_tune = name ~= nil and math.abs(cents) < 4
  -- the whole glass lights up when it is in tune, and goes back when it is not
  if in_tune ~= was_in then
    if in_tune then bright(1) else bright() end
  end
  was_in = in_tune
end

local function from_middle(deg, r)
  local a = math.rad(deg)
  return 233 + math.sin(a) * r, 253 - math.cos(a) * r
end

function draw()
  clear(radial(233, 193, 250, 0x232a4d, 0x0b0e1f, 0x151a33))
  local in_tune = name and math.abs(cents) < 4
  for i = -10, 10 do
    local long = i % 5 == 0
    local x0, y0 = from_middle(i * 6, long and 172 or 182)
    local x1, y1 = from_middle(i * 6, 196)
    line(x0, y0, x1, y1, i == 0 and 0x7ff0c9 or clear_by(0x9aa4d6, 0.55), long and 5 or 3)
  end
  local x0, y0 = from_middle(needle, 98)
  local x1, y1 = from_middle(needle, 166)
  if name then line(x0, y0, x1, y1, in_tune and 0x7ff0c9 or 0xffffff, 7) end
  text(name or "-", 233, 254, in_tune and 0x7ff0c9 or 0xffffff, 126)
  local words
  if song() then words = "Stop the music"
  elseif not name then words = "Play a note"
  elseif in_tune then words = "In tune"
  elseif math.abs(cents) < 15 then words = "Almost there"
  elseif cents < 0 then words = "Too low"
  else words = "Too high" end
  text(words, 233, 342, 0xc7cbe6, 27)
  if name then text(tostring(math.floor(hz + 0.5)) .. " Hz", 233, 380, 0x8f98c6, 22) end
end
