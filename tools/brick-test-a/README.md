# Test A: one seamless Brick (trial only, never merge)

Side-by-side test of three ways a Brick can do computer work. Nothing here ships.
Songs and test websites are made by these scripts; no real accounts, files or chats are used.

## State on 23 December

- `hands/` the Brick with hands (our provider and step shapes). `npx tsx hands/fake-model.test.ts` checks steering with no key.
- `round.ts hands|hermes <inputs> <out>` runs tasks 1 and 2. Both ways ran end to end on the test computer and were refused at a zero budget (402), as they should be.
- `setup/make-computer.py` built the image copy `universe-brick-testa` and made the one computer. Its id is in the project folder, `one-brick-23-dec/test-a/build/test-computer.json`. Do not run it again.
- Test songs: make them fresh with `make_songs.py` (the shared folder adds a tag to mp3 files, which changes their fingerprint).
- Still to do before the round: today's way. It needs Orbit, its database and the bot server run here; the computer must reach the bot server's model relay through a forwarder; and every Agent37 call from that local Orbit must go through a filter that only allows the test computer (its sweeps can delete other computers marked as throwaway). Orbit also refuses a computer whose AI budget is not zero, so the harness has to allow that for the test computer and say so in the results.
- Then: tasks 3 to 8 (test websites need a forwarder to the computer), random order, three repeats, blind result codes.
