# Artifact preview browser checks

Place this directory under `play/scripts` in a Game checkout with the Play dependencies and generated translations available. From `play` run

```sh
node scripts/cards-harness/screens.mjs
node scripts/cards-harness/stress.mjs
```

Use a local Playwright Chromium installation or set `CHROMIUM` to the local executable. The stress test also needs ffmpeg with libvpx. The screenshots default to `play/component-screens` and support `OUTPUT_DIR`.

These checks mount Discover, ArtifactCardView and the artifact window including Share and Change. They use generated fixture content, real Svelte markup, bundled English and Arabic, actual preview actions and the included WebP samples, captured from fabricated menu, Arabic page and document fixtures. The browser intercepts all requests. The outer Discover and chat panels, signed-in account, API responses, background app and save callback are local fixtures. Selecting a moment checks the outgoing edit and locale. No change is saved outside the page.

The 390 × 844 stress test renders 100 cards in All New and takes four scroll stops under 4× CPU throttling. It measures layout shifts, movement, attached sources, remaining cards and forced-GC JavaScript heap before code loads, while open and after teardown. The bundle remains after closing. The local VP8 sample tests the player independently from server encoding. This does not measure native media buffers or physical devices.
