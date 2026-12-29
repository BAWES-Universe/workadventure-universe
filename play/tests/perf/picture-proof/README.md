# Universe sign-in and camera · option 1

Open each PNG at its original resolution. These are direct Chromium screenshots of production-mode Game builds. The local test room used a fictional guest and the real Orbit logo, colors, background files and map response fields. The logo appears on sign-in. Camera setup keeps its existing layout and was captured without attached media devices.

The before build used `01eef9df1820214627a78a296c4ab0f5480da6fa`. The after build used this PR with both updated pictures. Desktop was 1280 × 800 and the touch viewport was 390 × 844, both at device scale 1. For each capture the browser waited for the form, fonts and, at sign-in, the logo. Caret and animations were hidden during capture.

| Screen | Original | Option 1 | Full frame | Excluding hint |
| --- | --- | --- | ---: | ---: |
| Camera · AR · desktop | [Before](camera-ar-desktop-before.png) | [After](camera-ar-desktop-after.png) | 0.069 | 0.069 |
| Camera · AR · phone | [Before](camera-ar-phone-before.png) | [After](camera-ar-phone-after.png) | 0.004 | 0.004 |
| Camera · EN · desktop | [Before](camera-en-desktop-before.png) | [After](camera-en-desktop-after.png) | 0.069 | 0.069 |
| Camera · EN · phone | [Before](camera-en-phone-before.png) | [After](camera-en-phone-after.png) | 0.004 | 0.004 |
| Sign-in · AR · desktop | [Before](login-ar-desktop-before.png) | [After](login-ar-desktop-after.png) | 0.466 | 0.366 |
| Sign-in · AR · phone | [Before](login-ar-phone-before.png) | [After](login-ar-phone-after.png) | 0.562 | 0.257 |
| Sign-in · EN · desktop | [Before](login-en-desktop-before.png) | [After](login-en-desktop-after.png) | 0.376 | 0.362 |
| Sign-in · EN · phone | [Before](login-en-phone-before.png) | [After](login-en-phone-after.png) | 0.302 | 0.257 |

Each figure is the mean absolute difference between matching red, green and blue channel values on a 0–255 scale. The last column excludes only the sign-in hint rectangle, rounded outward with a pixel of margin. Camera has no hint to exclude. The hint occupied the same bounds in every corresponding pair. Across the eight pairs the averages were 0.232 for the full frames and 0.174 outside the hint, weighting each pair equally. The largest individual channel change outside the hint was 6. These figures describe these captures only.

## What the browser downloaded

| Local test case | Before | After |
| --- | ---: | ---: |
| Sign-in with the Orbit URL | 818,097 bytes | 11,016 bytes |
| Sign-in without an Orbit URL | 1,523,819 bytes | 17,498 bytes |
| Camera setup | 1,523,819 bytes | 17,498 bytes |
| Unsupported browser notice | 1,523,819 bytes | 17,498 bytes |

Resource Timing showed a single background request per screen. Old Game with the new Orbit URL displayed the WebP. New Game given the old Orbit URL displayed the original PNG. Removing `structuredClone` in a fresh Chromium context exercised the unsupported-browser path. Both the sign-in and camera overlays still compute to `blur(6px)`.

The supplied conversion directory was unavailable. The replacements were reproduced from the two repository PNGs. Composite transparency onto black, scale to width 960 with Lanczos, round the height to the nearest pixel, apply Gaussian blur with radius 3 and encode WebP with quality 80 and method 6. A second conversion produced the same bytes. Both sizes match the brief. Identity with the prepared files could not be checked.

| Reproduced file | Dimensions | SHA-256 |
| --- | --- | --- |
| `background-blur-960.webp` | 960 × 540 | `5fb8a3591cc30998e34efe705c215eab32a204b925d5067ae4bf5f0c50412b5b` |
| `map-exemple-blur-960.webp` | 960 × 683 | `805117bb8c64b9a2929883c9f256f01eb471636863be2cdc75b9dbd276e64cef` |
