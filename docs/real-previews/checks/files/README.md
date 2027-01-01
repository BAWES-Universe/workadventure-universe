# Shared-file preview checks

These are isolated Chromium checks of the production Svelte file card and Drive tile. The page mounts both components with synthetic local files. It supplies the real preview reader, locale tables, Drive styles, icons and card utilities. The outer page, controls for opening and saving, file origin, authentication and Matrix transport are stand-ins. This check cannot establish full-client behavior or live server availability.

## Reproduce

Use an isolated test environment. Run the commands from the directory containing these scripts. Set GAME to the Game checkout with the file-preview changes and CHROMIUM to a local Chromium executable. Prepare Game as for Play tests, including npm ci at its root and the generated i18n files. The Node script resolves Playwright, esbuild, Svelte, TypeScript, Tailwind, PostCSS, Tabler icon data, the spreadsheet reader and the PSD reader through Play. The sample writer needs Python 3 with python-docx, python-pptx, openpyxl, PyMuPDF, DejaVu Sans on Linux, FFmpeg with libx264 and LibreOffice for the legacy and OpenDocument examples.

~~~sh
python3 fixtures.py
node harness.cjs "$GAME/play" . "$CHROMIUM"
~~~

The harness binds only to loopback and opens its own samples. It runs Chromium with local test options for a container and software WebGL. Run only the generated fixtures in a disposable environment. The browser blocks and records unexpected network destinations. To repeat only the renderer and encrypted picture round trips use the following command.

~~~sh
FILES_ONLY=1 node harness.cjs "$GAME/play" . "$CHROMIUM"
~~~

## What was checked

- The fixture-only rerun in files-only.json covers 41 samples. 31 produced a JPEG and ten returned a named state. These include an empty file, damaged PDF and slide package, password-protected PDF, unknown extension, a PSD saved without a small picture, HTML without the Drive service, a bare HEIC header and two mislabeled images. The HEIC file only exercises the unsupported-browser path. Apple package examples contain a synthetic preview.jpg. Neither native Apple export nor native HEIC decoding was exercised.
- For each fixture the harness calls the real senderPreview with an encrypted mock room. For 29 eligible files the mock receives a binary thumbnail, then the actual Matrix thumbnail reader checks and decrypts it from an in-memory URL. All 29 returned a JPEG. Songs and files with no available picture have no Matrix thumbnail. No outgoing request reached an outside origin. This tests the thumbnail path only.
- The eight PNGs show the mounted cards at 390 and 1440 pixels, in English and Arabic, with controlled content. The gallery, live timeline, opening and downloading are outside this harness.
- The earlier 50-card run in observations.json uses four document formats repeated with separate object URLs. It records card height, layout shift, frame time and heap samples while scrolling under 4× CPU throttling. The reported peak is a single sample at the end of scrolling. It excludes native browser and GPU memory. The final sample follows component destruction, URL revocation, cache clearing and forced collection. Fixture data remains mounted in the test environment. Compare the stress numbers only. The expanded fixture-only rerun supersedes the earlier renderer results.

This is a local sample run. Request duration, profiling and memory results vary with hardware and other work on the host.

## Second set with a winter menu and waterfront scenes

Run after the baseline. The extra script generates a one-page winter menu PDF with selectable text, four original waterfront illustrations, one short silent MP4, a ZIP and an MP3 test signal with an illustrated cover. The first run's video bars and other fixtures stay intact.

~~~sh
mkdir -p ../file-scenes
cp -R fixtures ../file-scenes/
python_script_dir="$PWD"
cd ../file-scenes
python3 "$python_script_dir/scenes.py"
SCENES_ONLY=1 node "$python_script_dir/harness.cjs" "$GAME/play" . "$CHROMIUM"
~~~
