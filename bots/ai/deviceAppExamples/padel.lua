-- Padel score: tap the half of whoever won the point. Shake to take the last one back.
local POINTS = { [0] = "0", "15", "30", "40" }
local score = { points = { 0, 0 }, games = { 0, 0 } }
local past = {}

local kept = load()
if kept and #kept == 4 then
  local function at(i) return string.byte(kept, i) - 48 end
  score.points, score.games = { at(1), at(2) }, { at(3), at(4) }
end

local function keep()
  local s = score
  save(string.char(48 + s.points[1], 48 + s.points[2], 48 + s.games[1], 48 + s.games[2]))
end

local function point(who)
  local mine, other = score.points[who], score.points[3 - who]
  past[#past + 1] = { score.points[1], score.points[2], score.games[1], score.games[2] }
  if #past > 40 then table.remove(past, 1) end
  if (mine == 3 and other < 3) or mine == 4 then
    score.points = { 0, 0 }
    score.games[who] = score.games[who] + 1
    if score.games[who] > 7 then score.games = { 0, 0 } end
    tone(660, 120, 0.6) tone(990, 260, 0.6)
  elseif mine == 3 and other == 4 then
    score.points = { 3, 3 }          -- back to deuce
    tone(440, 90)
  else
    score.points[who] = mine + 1
    tone(who == 1 and 520 or 700, 90)
  end
  keep()
end

function tap(x, y) point(y < 233 and 1 or 2) end

function update()
  awake(true)
  if shake() and #past > 0 then
    local p = table.remove(past)
    score.points, score.games = { p[1], p[2] }, { p[3], p[4] }
    tone(300, 150, 0.5, "triangle")
    keep()
  end
end

local function word(who)
  local n = score.points[who]
  return n == 4 and "Ad" or POINTS[n]
end

local function games(who, y)
  local n = score.games[who]
  if n > 3 then
    text(tostring(n), 372, y + 2, 0xffe07a, 34)
    return
  end
  for i = 0, 2 do
    circle(372, y - 16 + i * 18, 5.5, i < n and 0xffe07a or clear_by(0xffffff, 0.28))
  end
end

function draw()
  clear(0x1668c9)
  rect(0, 233, 466, 233, 0x0f4f9f)
  line(0, 233, 466, 233, clear_by(0xffffff, 0.35), 3)
  text("Them", 233, 92, 0xcfe4ff, 27)
  text(word(1), 233, 166, 0xffffff, 104)
  text(word(2), 233, 320, 0xffffff, 104)
  text("Us", 233, 388, 0xcfe4ff, 27)
  games(1, 150)
  games(2, 316)
end
