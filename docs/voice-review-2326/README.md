# Voice approval evidence for #2326

The PNGs show fictional before and after mockups. The files here are for review only. Keep this evidence branch out of the release.

## Reproducing the synthetic comparison

Use a scratch checkout containing game PRs #2327 (`2e38cb45`), #2328 (`b8d47432`) and #2329 (`27ef403d`), including its #2315 base (`ec4bc6f7`). Bring [replay.mts](replay.mts) to the same path under `docs/voice-review-2326` in that checkout. With Node 22 and the game and voice-worker dependencies installed, run from the repository root

```sh
voice-worker/node_modules/.bin/tsx docs/voice-review-2326/replay.mts
```

The script uses the generated examples, worker recognition, attention, VoiceCalls, private draft history and speech receipts. Scripted hypotheses, access checks, transport and decision scores are synthetic. Each row groups a setting and language. The prompt array gives sent, privately reviewed and lost counts. The side array gives sent, privately reviewed and cleared counts. The preview and final arrays give wrong-language counts and denominators. The flags object should stay empty.

The rehearsal observed 27 accepted receipts over 76 runs. No side speech produced a receipt. The strict example lost an additional mixed-language request. Three extra withdrawals produced two clears and one corrected send. These observations cannot measure real accuracy, latency, cost or chat replies. No recordings, chat history or credentials are needed.

## Resolving the overlap

The rehearsal found fifteen conflict regions across five files. The patch [resolve-from-pr4.patch](resolve-from-pr4.patch) contains only the deltas from the PR4 versions to the tested combination. Four files require edits. Keep PR4’s entire BotVoiceDraft.ts as the fifth. The scratch dry run with git apply --check --no-index succeeded against the five original #2329 files. Use the patch as a reference if either tip has changed. The remaining automatically combined files and new PR2 files still belong in the integration. The patch alone does not install PR2.

| File | Regions | Resolution |
| --- | ---: | --- |
| bots/client/BotClient.ts | 1 | Keep PR4 preflight, non-mutating attention and onSpeakerRetired. Keep PR2 typedLineFor before the waits and learn only after attention and permission. |
| bots/voice/VoiceCalls.ts | 7 | Keep PR4 review and cancellation logic. Pass languages on ordinary mode choices only. Restore the per-person code map and typed inference, lane and room hints, refresh packets and deletion on retirement, space exit and shutdown. Keep PR4's retraction path before the microphone check. Keep one copy of the retiredThrough and roomReturns maps, the per-request quota guard and the retirement callback. The shared-room acknowledgement in sendPeople needs PR2’s per-person hints on the roster. |
| bots/voice/protocol.ts | 1 | Keep PR4 draft states including retracted and confirmed. Add PR2 language fields and recognition.languages. |
| messages/protos/messages.proto | 2 | Keep the PR4 draft comment and optional confirmVoiceTurn 6 and discardVoiceTurn 7, plus repeated languages 4. Regenerate the messages package. |
| play/src/front/Chat/Bots/BotVoiceDraft.ts | 4 | Keep the complete PR4 reducer. It includes PR2 hidden previews and typed precedence. Choosing only individual marked hunks would leave a duplicate retracted member. |

The private confirmation uses VoiceModeChoiceMessage.create, which supplies an empty language list automatically. Treat confirmation and discard as separate actions so they cannot change the current voice preferences. PR4's group-listening behavior takes precedence in the combined version.

## Verification

- Scratch generated protobuf messages round-tripped ordinary choices and both private review actions.
- 326 bot tests passed, including seven scratch contract tests. The seven exercise typed correction on both transports, participant ID reassignment and protobuf defaults. The two branch suites include known and unknown UUID return, stale acknowledgements, and delayed allowance replies.
- 86 game tests passed in isolated jsdom runners. The UI runner omitted styles and the proximity runner stubbed unrelated UI and telemetry modules.
- Four original reassignment probes failed before the first identity fixes. Repeating them after the fixes showed no old draft on worker disconnection and no usable receipt for the new occupant.
- 66 more worker checks passed in the combined checkout with a local LiveKit 1.8.4 server and synthetic media. They cover the three-person return, access denial, private confirmation and observer paths. No real microphone, provider or Live decision route was used. Rerun the repository checks against the eventual integration head.
