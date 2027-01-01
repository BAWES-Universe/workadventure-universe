# Real previews in Universe

The left column contains the approved drawings from pages 9–13. The other columns show the implementation at 390 and 1440 CSS pixels. Open a picture at full size to read the copy. The controls, text and layout are from Game. Chromium mounted the components with a fixture account, invented content, local responses and a test host. There is no production account, map or external chat app in these images.

## What a link carries

| Drawing, page 9 | English JPEG | Arabic JPEG |
| --- | --- | --- |
| ![Link concept](drawings/p-09.png) | ![Menu at link size](screens/link-en.jpg) | ![Arabic page at link size](screens/link-ar.jpg) |

These are actual 1200 × 630 outputs from Orbit’s document wrapper, readiness rules and image encoder in a local Chromium run. The private renderer, object store and external link readers have separate acceptance checks below.

## Discover

The existing Discover actions stay. Two cards fit on a phone. Desktop uses the three-column panel. The overflow menu can cover part of a title drawn into the source image, especially in RTL. The title below remains readable. The template rail and surrounding map are outside this fixture.

| Drawing, page 10 | English, 390 px | Arabic, 390 px |
| --- | --- | --- |
| ![Approved Discover](drawings/p-10.png) | ![Discover in English](screens/discover-en-390.png) | ![Discover in Arabic](screens/discover-ar-390.png) |

| Drawing, page 10 | English, 1440 px | Arabic, 1440 px |
| --- | --- | --- |
| ![Approved Discover](drawings/p-10.png) | ![Discover in English](screens/discover-en-1440.png) | ![Discover in Arabic](screens/discover-ar-1440.png) |

## Artifact messages

The same game and document appear in a chat. The existing Open action stays on each card. These two messages show the component without the message composer or timeline.

| Drawing, page 11 | English, 390 px | Arabic, 390 px |
| --- | --- | --- |
| ![Approved Artifact messages](drawings/p-11.png) | ![Artifact messages in English](screens/chat-en-390.png) | ![Artifact messages in Arabic](screens/chat-ar-390.png) |

| Drawing, page 11 | English, 1440 px | Arabic, 1440 px |
| --- | --- | --- |
| ![Approved Artifact messages](drawings/p-11.png) | ![Artifact messages in English](screens/chat-en-1440.png) | ![Artifact messages in Arabic](screens/chat-ar-1440.png) |

## Files sent in chat

Paper fits whole, including its margins. This makes first-page text small. A locked PDF, an empty file and damaged content show words. The file details isolate the size and extension for Arabic. The compact chat list uses the shared reader but is outside these captures.

| Drawing, page 11 | English, 390 px | Arabic, 390 px |
| --- | --- | --- |
| ![Approved Files sent in chat](drawings/p-11.png) | ![Files sent in chat in English](screens/files-chat-en-390.png) | ![Files sent in chat in Arabic](screens/files-chat-ar-390.png) |

| Drawing, page 11 | English, 1440 px | Arabic, 1440 px |
| --- | --- | --- |
| ![Approved Files sent in chat](drawings/p-11.png) | ![Files sent in chat in English](screens/files-chat-en-1440.png) | ![Files sent in chat in Arabic](screens/files-chat-ar-1440.png) |

## Drive

The tile body, aspect ratio and metadata come from Game. The surrounding layout is a test grid. The samples include a winter menu, sailboats, a ZIP, a slide, a model, a table and a short sound with a cover. The sound is a synthetic test signal.

| Drawing, page 12 | English, 390 px | Arabic, 390 px |
| --- | --- | --- |
| ![Approved Drive](drawings/p-12.png) | ![Drive in English](screens/files-drive-en-390.png) | ![Drive in Arabic](screens/files-drive-ar-390.png) |

| Drawing, page 12 | English, 1440 px | Arabic, 1440 px |
| --- | --- | --- |
| ![Approved Drive](drawings/p-12.png) | ![Drive in English](screens/files-drive-en-1440.png) | ![Drive in Arabic](screens/files-drive-ar-1440.png) |

## Share

On phones the panel sits at the bottom and Copy stays reachable. The shown picture uses the wide link proportions. The existing publication and name controls remain. The Arabic preview credit is translated. Its inherited name-setting example can still quote English. Recheck it with the separate name-setting change.

| Drawing, page 13 | English, 390 px | Arabic, 390 px |
| --- | --- | --- |
| ![Approved Share](drawings/p-13.png) | ![Share in English](screens/share-en-390.png) | ![Share in Arabic](screens/share-ar-390.png) |

| Drawing, page 13 | English, 1440 px | Arabic, 1440 px |
| --- | --- | --- |
| ![Approved Share](drawings/p-13.png) | ![Share in English](screens/share-en-1440.png) | ![Share in Arabic](screens/share-ar-1440.png) |

## Change

The owner can choose all three moments. Here the second is selected. Back to automatic is available for a changed choice. The four locale and width runs verified the choice and locale sent to the fixture API. These illustrations use local game states to exercise the picker. Actual H.264 capture was tested separately.

| Drawing, page 13 | English, 390 px | Arabic, 390 px |
| --- | --- | --- |
| ![Approved Change](drawings/p-13.png) | ![Change in English](screens/picker-en-390.png) | ![Change in Arabic](screens/picker-ar-390.png) |

| Drawing, page 13 | English, 1440 px | Arabic, 1440 px |
| --- | --- | --- |
| ![Approved Change](drawings/p-13.png) | ![Change in English](screens/picker-en-1440.png) | ![Change in Arabic](screens/picker-ar-1440.png) |

## What the checks found

| Check | Observed result | Scope |
| --- | --- | --- |
| Discover with 100 cards at 4× CPU throttling | Four visible clip requests, at most one playing, zero during scroll, zero offscreen requests. Height stayed at 9,508 px. Layout shift was zero. No cards or video sources remained after teardown. | Chromium at 390 × 844 with a silent WebM. JavaScript heap was 615 KiB before loading, 4,882 KiB open and 1,933 KiB after forced collection with the bundle retained. |
| File chat with 50 items at 4× CPU throttling | No card height changes. 16 previews completed during the scroll. Cumulative layout shift was 0.0037 and p95 frame time was 300 ms. Heap was 11.0 MB before, 14.3 MB at the end of the scroll and 12.4 MB after cleanup. | A shared runner. Repeat on a representative device. The long frames and incomplete heap return are open performance findings. Neither heap measurement includes native or GPU allocations. |
| Files | 31 local renders and 10 named outcomes from 41 synthetic inputs. 29 small encrypted picture uploads came back through the thumbnail reader. No outside requests observed. | The Matrix transport was simulated. This checks previews only. See the [samples and limits](checks/files/README.md). |
| Native PostgreSQL 16.16 | Two Node workers and distinct database connections. Fresh work beat 200 older saves. Global and per-person limits held. A replacement process took an expired lease, a stale completion was ignored, deletion retired both stills and scoped file claims stayed separate. | Minimal tables with the real migration. Forced expiry after process termination. No service calls. |

During review we fixed the late arrival of a clip during a hold, shared work being cancelled when one of two identical file cards scrolled away, Arabic file details, mobile picker layering and missing collection tiles. The screenshot session does not certify memory recovery, the isolation of a deployed service or delivery in outside apps.

## Repeat locally

1. Use the Game Share branch for [cards and gestures](../../play/scripts/cards-harness/README.md) and #2549 for [file previews](checks/files/README.md). The two branches can be tested separately. The file scripts create samples in their working directory. Use a temporary copy.
2. For the raw link images, set GAME to this checkout, enter the Orbit #1369 checkout with dependencies and the Prisma client generated, and supply CHROMIUM and a new PREVIEW_OUTPUT directory. Run `node --import tsx "$GAME/docs/real-previews/checks/orbit.cjs"`. The redirect case should fail to capture the other page.
3. From Orbit run `node --import tsx scripts/check-preview-queue.ts` for the in-memory test. For two independent processes use a disposable Linux x64 environment as an ordinary user. Copy [queue.cjs](checks/queue.cjs) to a new temporary directory and install `@embedded-postgres/linux-x64@16.16.0-beta.19` and `pg@8.23.1` there. Ensure its PostgreSQL binaries are executable. From the Orbit repository run `node "$TEMP_DIR/queue.cjs"` with TEMP_DIR set to that directory. It creates and removes a fresh local cluster. See the [tested installation steps](checks/queue.md), including the symlink preparation. The test packages use MIT and the database itself uses the PostgreSQL License.
4. For actual encoding use the [clip checks](https://github.com/BAWES-Universe/workadventure-universe-admin/pull/1368) and [conversion checks](https://github.com/BAWES-Universe/workadventure-universe-admin/pull/1369). The local Office comparison preserved the table and slide shapes in the generated examples, with a small rightward shift of the older PPT title. Original legacy files and the production image still need checking.

## Owner checks before sign-off

- [ ] Set up and validate both isolated workers. Prove a real allowed-host dependency produces the still and clip. Compare genuine older DOC and PPT files. Exercise unavailable and recovered services and the live bucket.
- [ ] In a connected test account, verify owner, chat member, link holder and stranger views before and after withdrawal. Confirm private responses have private, no-store caching. Check encrypted sends and reads using generated samples and the connected client.
- [ ] On iPhone and Android, try a 450 ms tap, a hold, scrolling through a hold, reduced motion, data saving and low power mode. Check slow files, heap recovery, and a real HEIC.
- [ ] Paste a fresh link and its next published version into WhatsApp, iMessage, Telegram and Slack. Check the visible version, description and credit, and compare the changed image address. Old messages may keep an earlier picture.
