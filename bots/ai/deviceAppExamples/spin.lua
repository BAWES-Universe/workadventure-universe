-- Spin: lay the Brick flat and spin it. How many times round before it stops?
local best = tonumber(load() or "") or 0
local turns, still, angle, last, done = 0, 0, -17, 0, false

turned(0)

local function again()
  turned(0)
  turns, still, last, done = 0, 0, 0, false
end

function tap() again() end

function update(dt)
  local _, _, z = turned()
  local speed = math.abs(z - last) / dt
  -- the three comets stay where they are in the room while the glass turns under them
  angle = (angle - (z - last)) % 360
  last = z
  if speed > 25 then awake(true) end
  if done then
    -- a new spin starts the count again
    if speed > 120 then again() end
    return
  end
  local now = math.floor(math.abs(z) / 360)
  if now > turns then
    turns = now
    tone(520 + math.min(turns, 40) * 30, 60, 0.4, "triangle")
  end
  still = speed < 25 and still + dt or 0
  if still > 2 and turns > 0 then
    done = true
    if turns > best then
      best = turns
      save(tostring(best))
      tone(880, 120) tone(1175, 220)
    end
  end
end

local TAIL = 69

local function at(deg)
  local a = math.rad(deg)
  return 233 + math.sin(a) * 204, 233 - math.cos(a) * 204
end

function draw()
  clear(radial(233, 193, 250, 0xffb340, 0xb8371c, 0xf0722e))
  for k = 0, 2 do
    local head = angle + 90 + k * 120
    local tx, ty = at(head - TAIL)
    local hx, hy = at(head)
    local fade = linear(tx, ty, clear_by(0xfff3d6, 0), hx, hy, clear_by(0xfff3d6, 0.9), clear_by(0xfff3d6, 0.3))
    arc(233, 233, 204, head - TAIL, head, fade, 14, "flat")
    circle(hx, hy, 7, 0xfff3d6)
  end
  text(tostring(turns), 233, 219, 0xffffff, 150)
  text(turns == 1 and "turn" or "turns", 233, 298, 0xfff0d8, 34)
  text(best > 0 and "Best " .. best or "Spin me", 233, 345, 0xffe2b8, 24)
end
