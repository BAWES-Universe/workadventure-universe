# Test A: one Brick, three ways (trial only, never merged)

Compares three ways a Brick does computer work, for the plan "One seamless Brick". Nothing here is part of the product.

- `tasks.ts` the eight tasks, the same for every way. `run.ts` does one run: `run.ts <today|hands|hermes> <tasks> <songs> <out>`.
- `ways/` how the made-up person's words and buttons reach each way: today's chat, Hermes directly, the Brick with hands.
- `hands/` the trial loop (the Brick's own tools for terminal, files, browser and screen). `fake-model.test.ts` checks its steering without a model.
  `measure-song.mjs` measures a song and says what is unsure; `facts.ts` holds the Brick's words and pages against it. `open-page.mjs` opens a page once on
  desktop and phone and presses play.
- `today/` plumbing for a local copy of Universe and Orbit, both unchanged: a fence so Orbit can only touch the one test computer, a tunnel so that
  computer reaches the local copy, local file store and AI gateway, a seed for a made-up person and Brick, a chat client.
- `setup/` makes the one test computer (once) and gives it a fresh home folder before every run.
- `make_songs.py` the two made-up songs with known tempo and sections (now the second set, drawn by chance, for the repair round). `sites.mjs` the test websites; their log is the proof of what was done.
- `check-page.cjs` opens a delivered page on a phone and a desktop size and writes down which song really plays.

Every run uses the test computer's own AI token, whose budget is the hard limit. Only the computer named in `TEST_COMPUTER_FILE` can be reached.
