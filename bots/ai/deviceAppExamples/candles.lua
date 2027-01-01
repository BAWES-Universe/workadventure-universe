-- Birthday candles: blow to put them out, one after another. Tap to light them again.
local CANDLES = {
  { x = 153, color = 0x7fd4ff }, { x = 206, color = 0xff8fb4 },
  { x = 260, color = 0x8ff0b0 }, { x = 313, color = 0xffd76a },
}
local blown, t, lean = 0, 0, 0
-- the tune, one note at a time: note, and how long until the next
local TUNE = { { 392, 0.3 }, { 392, 0.3 }, { 440, 0.6 }, { 392, 0.6 }, { 523, 0.6 }, { 494, 1.0 } }
local note, wait = nil, 0

local function light()
  blown, note = 0, nil
  for i, c in ipairs(CANDLES) do c.lit, c.out = true, 0 end
end
light()
mic(true)

function tap() light() tone(660, 90) tone(880, 140) end

function update(dt)
  awake(true)
  t = t + dt
  local air = song() and 0 or loud()
  lean = lean + (math.max(0, air - 0.25) * 40 - lean) * math.min(1, dt * 10)
  if air > 0.55 then blown = blown + dt end
  if blown > 0.35 then
    blown = 0
    for _, c in ipairs(CANDLES) do
      if c.lit then
        c.lit = false
        tone(240, 180, 0.4, "noise")
        break
      end
    end
    local any = false
    for _, c in ipairs(CANDLES) do any = any or c.lit end
    if not any then note, wait = 1, 0.6 end
  end
  if note then
    wait = wait - dt
    if wait <= 0 then
      local n = TUNE[note]
      tone(n[1], n[2] * 900, 0.35)
      wait = n[2]
      note = TUNE[note + 1] and note + 1 or nil
    end
  end
  for _, c in ipairs(CANDLES) do
    if not c.lit then c.out = c.out + dt end
  end
end

local function flame(x, y, tip)
  circle(x, y - 16, 52, radial(x, y - 16, 52, clear_by(0xffbe5a, 0.55), clear_by(0xffbe5a, 0)))
  local p = {}
  local function curve(x0, y0, cx, cy, x1, y1)
    for i = 0, 7 do
      local s = i / 8
      local u = 1 - s
      p[#p + 1] = x + u * u * x0 + 2 * u * s * cx + s * s * x1
      p[#p + 1] = y + u * u * y0 + 2 * u * s * cy + s * s * y1
    end
  end
  curve(-11, 0, -15 + tip, -22, tip * 2.2, -44)
  curve(tip * 2.2, -44, 15 + tip * 0.6, -20, 11, 0)
  curve(11, 0, 0, 7, -11, 0)
  shape(p, 0xffb13b)
  pill(x + tip * 0.3 - 5.5, y - 20, 11, 20, 0xfff1b8)
end

local function smoke(x, drift)
  local left, right = {}, {}
  for i = 0, 11 do
    local s = i / 11
    local u = 1 - s
    local px = u * u * u * x + 3 * u * u * s * (x + 16 + drift) + 3 * u * s * s * (x - 8 + drift) + s * s * s * (x + 14)
    local py = u * u * u * 166 + 3 * u * u * s * 150 + 3 * u * s * s * 138 + s * s * s * 118
    local w = 2 * (1 - s * 0.6)
    left[#left + 1], left[#left + 2] = px - w, py
    right[#right + 1] = { px + w, py }
  end
  for i = #right, 1, -1 do left[#left + 1], left[#left + 2] = right[i][1], right[i][2] end
  shape(left, clear_by(0xffffff, 0.45))
end

function draw()
  clear(radial(233, 193, 250, 0x5a2a63, 0x1d0a26, 0x3a1745))
  for i, c in ipairs(CANDLES) do
    rect(c.x - 9, 188, 18, 74, c.color)
    circle(c.x, 188, 9, c.color)
    line(c.x, 179, c.x, 177, 0x4a3340, 3)
    line(c.x, 184, c.x, 177, 0x4a3340, 3)
    if c.lit then
      flame(c.x, 180, 7 + lean + math.sin(t * 9 + i * 2) * 2.5)
    elseif c.out < 4 then
      smoke(c.x, math.sin(t * 2 + i) * 6)
    end
  end
  -- the shadow lies on the table, behind the cake
  shadow(233, 354, 296, 18, 9, 14, 0.4)
  box(233, 304, 260, 96, 22, 0xf7e6d3)
  box(233, 270, 260, 44, 22, 0xff86ab)
  for _, d in ipairs({ { 130, 30 }, { 178, 44 }, { 232, 26 }, { 288, 40 }, { 336, 28 } }) do
    pill(d[1] - 15, 270, 30, d[2], 0xff86ab)
  end
  local any = false
  for _, c in ipairs(CANDLES) do any = any or c.lit end
  text(any and "Blow!" or "Happy birthday!", 233, 404, 0xffffff, 36)
end
