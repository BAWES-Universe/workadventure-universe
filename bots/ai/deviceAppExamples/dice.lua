-- Dice: tap or shake to roll two dice.
local PIPS = {
  { 0, 0 }, { -1, -1, 1, 1 }, { -1, -1, 0, 0, 1, 1 }, { -1, -1, 1, -1, -1, 1, 1, 1 },
  { -1, -1, 1, -1, 0, 0, -1, 1, 1, 1 }, { -1, -1, 1, -1, -1, 0, 1, 0, -1, 1, 1, 1 },
}
local SIDE, HOPS = 112, 0.9
local dice = {
  { x = 168, y = 236, n = 4, rest = -9, turn = -9 },
  { x = 300, y = 246, n = 3, rest = 11, turn = 11 },
}
local rolling, beat = 0, 0

local function roll()
  if rolling > 0 then return end
  rolling = HOPS
  for _, d in ipairs(dice) do d.spin = (math.random(2) * 2 - 3) * math.random(300, 520) end
end

function tap() roll() end

function update(dt)
  if shake() then roll() end
  if rolling <= 0 then return end
  rolling = rolling - dt
  beat = beat - dt
  if beat <= 0 and rolling > 0.12 then
    beat = 0.09
    for _, d in ipairs(dice) do d.n = math.random(6) end
    tone(240 + math.random(260), 25, 0.5, "triangle")
  end
  local left = math.max(rolling, 0) / HOPS
  for _, d in ipairs(dice) do d.turn = d.rest + d.spin * left * left end
  if rolling <= 0 then tone(dice[1].n == dice[2].n and 1320 or 880, 140, 0.6) end
end

local function die(d, lift)
  local x, y, t = d.x, d.y - lift, d.turn
  local a = math.rad(t)
  local c, s = math.cos(a), math.sin(a)
  -- the light comes from the die's own top left corner
  local hx, hy = (c - s) * SIDE / 2, (s + c) * SIDE / 2
  shadow(d.x, d.y + 14, SIDE - lift / 2, SIDE - lift / 2, 25, 24, 0.45, t)
  box(x, y, SIDE, SIDE, 25, linear(x - hx, y - hy, 0xffffff, x + hx, y + hy, 0xe9e2d6), t)
  box(x, y, SIDE - 5, SIDE - 5, 22, clear_by(0xffffff, 0.6), t)
  box(x, y, SIDE - 9, SIDE - 9, 20, linear(x - hx, y - hy, 0xfdfcfb, x + hx, y + hy, 0xe9e2d6), t)
  local p, z = PIPS[d.n], SIDE * 0.26
  for i = 1, #p, 2 do
    local px, py = p[i] * z, p[i + 1] * z
    local cx, cy = x + px * c - py * s, y + px * s + py * c
    circle(cx, cy + 1.6, 9.5, clear_by(0xffffff, 0.9))
    circle(cx, cy - 0.4, 9.2, 0x1b1722)
  end
end

function draw()
  clear(radial(233, 193, 250, 0x1f9468, 0x07402f, 0x0f6a4b))
  ring(233, 233, 196, clear_by(0x4fc79a, 0.5), 2)
  local left = math.max(rolling, 0) / HOPS
  local lift = math.abs(math.sin(left * math.pi * 3)) * 46 * left
  die(dice[1], lift)
  die(dice[2], lift * 0.8)
  if rolling <= 0 then text(tostring(dice[1].n + dice[2].n), 233, 112, 0xffffff, 70) end
  text("Tap or shake to roll", 233, 369, 0xc9f2e0, 25)
end
