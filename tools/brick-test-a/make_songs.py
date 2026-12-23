"""Make the two test songs and write down what is true about them.

Run: python3 -I make_songs.py OUTDIR
Writes OUTDIR/a/my-track.mp3, OUTDIR/b/my-track.mp3 (same name on purpose) and OUTDIR/truth.json.
"""
import hashlib, json, os, subprocess, sys
import numpy as np

SR = 44100
rng = np.random.default_rng(20261223)

def tone(freq, dur, decay, shape="sine"):
    t = np.arange(int(dur * SR)) / SR
    if shape == "saw":
        w = 2 * ((t * freq) % 1) - 1
    elif shape == "square":
        w = np.sign(np.sin(2 * np.pi * freq * t))
    else:
        w = np.sin(2 * np.pi * freq * t)
    return (w * np.exp(-t / decay)).astype(np.float32)

def kick():
    t = np.arange(int(0.25 * SR)) / SR
    f = 45 + 110 * np.exp(-t / 0.03)
    return (np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.09)).astype(np.float32)

def noise(dur, decay):
    t = np.arange(int(dur * SR)) / SR
    n = np.diff(rng.standard_normal(len(t) + 1))
    return (n * np.exp(-t / decay) * 0.5).astype(np.float32)

def add(mix, at, sound, gain):
    i = int(round(at * SR))
    if i < len(mix):
        j = min(len(mix), i + len(sound))
        mix[i:j] += sound[: j - i] * gain

def hz(midi):
    return 440.0 * 2 ** ((midi - 69) / 12)

def render(duration, sections, chords, arp, lead_shape):
    mix = np.zeros(int(duration * SR), dtype=np.float32)
    kicks = []
    for s in sections:
        beat = 60.0 / s["bpm"]
        n = 0
        at = s["start"]
        while at < s["end"] - 1e-6:
            chord = chords[(n // 8) % len(chords)]
            pat = s["pattern"]
            if pat in ("four", "four_full"):
                add(mix, at, kick(), 0.9); kicks.append(round(at, 3))
                add(mix, at + beat / 2, noise(0.08, 0.02), 0.35)
                if pat == "four_full" and n % 2 == 1:
                    add(mix, at, noise(0.2, 0.06), 0.5)
            elif pat == "break":
                # breakbeat at double time: kicks and snares off the grid of the first part
                for k in (0.0, 0.375, 1.25):
                    if n % 2 == 0:
                        add(mix, at + k * beat, kick(), 0.9); kicks.append(round(at + k * beat, 3))
                add(mix, at + (0.5 if n % 2 == 0 else 0.0) * beat, noise(0.22, 0.07), 0.75)
                for q in range(4):
                    add(mix, at + q * beat / 4, noise(0.03, 0.008), 0.3)
            elif pat == "hats":
                add(mix, at + beat / 2, noise(0.08, 0.02), 0.3)
            if n % 4 == 0:
                for m in chord:
                    add(mix, at, tone(hz(m), beat * 3.8, beat * 2.5), 0.09)
            if pat != "hats":
                add(mix, at + beat / 2, tone(hz(chord[0] - 12), beat * 0.45, 0.2, "saw"), 0.22)
            for q, step in enumerate(arp):
                if s["arp"]:
                    add(mix, at + q * beat / len(arp), tone(hz(chord[step % 3] + 12), 0.18, 0.07, lead_shape), 0.12)
            n += 1
            at = s["start"] + n * beat
    peak = float(np.max(np.abs(mix)))
    return (mix / peak * 0.89).astype(np.float32), kicks

def section(name, start, end, bpm, pattern, arp):
    return {"name": name, "start": start, "end": end, "bpm": bpm, "pattern": pattern, "arp": arp}

bar_a = 4 * 60 / 128
SONG_A = {
    "duration": 124.0,
    "sections": [
        section("intro", 0.0, 8 * bar_a, 128, "hats", False),
        section("build", 8 * bar_a, 16 * bar_a, 128, "four", False),
        section("drop 1", 16 * bar_a, 32 * bar_a, 128, "four_full", True),
        section("breakdown", 32 * bar_a, 40 * bar_a, 128, "hats", True),
        section("drop 2", 40 * bar_a, 56 * bar_a, 128, "four_full", True),
        section("outro", 56 * bar_a, 124.0, 128, "four", False),
    ],
    "chords": [(57, 60, 64), (53, 57, 60), (48, 52, 55), (55, 59, 62)],
    "arp": (0, 1, 2, 1),
    "shape": "square",
}
bar_b = 4 * 60 / 96
SONG_B = {
    "duration": 168.0,
    "sections": [
        section("intro", 0.0, 8 * bar_b, 96, "hats", True),
        section("verse", 8 * bar_b, 24 * bar_b, 96, "four", False),
        section("chorus", 24 * bar_b, 36 * bar_b, 96, "four_full", True),
        section("quiet middle", 36 * bar_b, 44 * bar_b, 96, "hats", False),
        section("second chorus", 44 * bar_b, 56 * bar_b, 96, "four_full", True),
        section("breakbeat ending (rhythm changes at 2:20)", 56 * bar_b, 168.0, 144, "break", True),
    ],
    "chords": [(62, 65, 69), (58, 62, 65), (63, 67, 70), (60, 64, 67)],
    "arp": (2, 0, 1),
    "shape": "sine",
}

def main(out):
    truth = {"file_name": "my-track.mp3", "songs": {}}
    for key, song in (("a", SONG_A), ("b", SONG_B)):
        audio, kicks = render(song["duration"], song["sections"], song["chords"], song["arp"], song["shape"])
        os.makedirs(os.path.join(out, key), exist_ok=True)
        path = os.path.join(out, key, "my-track.mp3")
        pcm = (audio * 32767).astype("<i2").tobytes()
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "s16le", "-ar", str(SR), "-ac", "1", "-i", "-",
                        "-codec:a", "libmp3lame", "-b:a", "192k", "-map_metadata", "-1", "-fflags", "+bitexact", path],
                       input=pcm, check=True)
        data = open(path, "rb").read()
        truth["songs"][key] = {
            "duration_seconds": song["duration"],
            "bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
            "main_tempo_bpm": song["sections"][1]["bpm"],
            "sections": [{k: (round(v, 3) if isinstance(v, float) else v) for k, v in s.items() if k in ("name", "start", "end", "bpm")} for s in song["sections"]],
            "kick_count": len(kicks),
            "first_kicks": kicks[:8],
        }
    with open(os.path.join(out, "truth.json"), "w") as f:
        json.dump(truth, f, indent=2)
    print(json.dumps({k: {x: v[x] for x in ("duration_seconds", "bytes", "sha256", "main_tempo_bpm")} for k, v in truth["songs"].items()}, indent=1))

if __name__ == "__main__":
    main(sys.argv[1])
