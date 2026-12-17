# Login and camera comparison

The eight pairs have **99,275 changed pixels out of 5,412,640**. The largest channel difference was 1 out of 255. ImageMagick and Pillow decoded the 1440 × 1024 PNG and WebP to identical RGBA pixels. Cold visits requested one background each. The built-in image fell from 1,523,819 bytes for PNG to 1,011,858 bytes for lossless WebP.

| Screen | Language | View | Original PNG | Lossless WebP | Changed pixels |
| --- | --- | --- | --- | --- | --- |
| Login | English | Desktop | [Before](login-en-desktop-before.png) | [After](login-en-desktop-after.png) | [26,525 / 1,024,000](difference-login-en-desktop.png) |
| Login | English | Phone | [Before](login-en-phone-before.png) | [After](login-en-phone-after.png) | [7,381 / 329,160](difference-login-en-phone.png) |
| Login | Arabic | Desktop | [Before](login-ar-desktop-before.png) | [After](login-ar-desktop-after.png) | [26,083 / 1,024,000](difference-login-ar-desktop.png) |
| Login | Arabic | Phone | [Before](login-ar-phone-before.png) | [After](login-ar-phone-after.png) | [7,379 / 329,160](difference-login-ar-phone.png) |
| Camera | English | Desktop | [Before](camera-en-desktop-before.png) | [After](camera-en-desktop-after.png) | [14,833 / 1,024,000](difference-camera-en-desktop.png) |
| Camera | English | Phone | [Before](camera-en-phone-before.png) | [After](camera-en-phone-after.png) | [824 / 329,160](difference-camera-en-phone.png) |
| Camera | Arabic | Desktop | [Before](camera-ar-desktop-before.png) | [After](camera-ar-desktop-after.png) | [15,430 / 1,024,000](difference-camera-ar-desktop.png) |
| Camera | Arabic | Phone | [Before](camera-ar-phone-before.png) | [After](camera-ar-phone-after.png) | [820 / 329,160](difference-camera-ar-phone.png) |

Each link opens a full-size screenshot or pixel difference. The PNG captures are original browser output. White marks a changed pixel, including a one-level shift. [Capture and asset hashes](hashes.json) record each side independently.

Playwright captured the running game in Chromium using a fictional room and character on local production builds. Both builds included the same loading measurements from G1. Desktop used 1280 × 800, and the touch-emulated phone used 390 × 844. Both used a pixel ratio of 1 with reduced motion and hidden carets. The Arabic locale retains some English labels on both builds.

The comparison counted each pixel with any difference across its four decoded RGBA channels. It used no masks or tolerance. Black means the pixels match.

## Controls

A second fresh capture of each original screen produced the same PNG bytes as its first capture, so each repeat uses the existing file. A separate build without timing instrumentation matched all eight originals too.

At native size, drawing just the PNG and WebP on a Chromium canvas reproduced one-level RGB differences at 196,980 partially transparent pixels. Alpha and all opaque pixels matched. The screenshot differences were repeatable in this browser. They came from rendering the two formats, even though the decoded source pixels matched.
