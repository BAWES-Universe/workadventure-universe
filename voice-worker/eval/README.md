# Voice evaluation

Run from `voice-worker` after `npm ci` with Node 22 or later. The commands make no provider calls. They print aggregate JSON only. The checks also run before the worker suite.

```sh
npm run --silent eval:voice -- held-out baseline
npm run --silent eval:voice -- held-out fake
node --import tsx --test eval/checks.ts
```

Without a manifest these use generated tones and scripted hypotheses, including deliberately wrong answers. The two synthetic splits repeat cases under invented IDs to exercise the harness. They establish no accuracy, price or timing claims. Never tune from them.

## Private data contract

Collect purpose-made, consented recordings outside the checkout. Use one folder per hearing adapter and decision route. Store a JSON object per line in a private JSONL manifest. The source object must match the adapter, hearing model, route and decision model specified on the command line. Use none for a baseline decision model. Each row conforms to `Sample` in [corpus.ts](corpus.ts). See [fixtures.ts](fixtures.ts) for executable examples. To generate a schema example on a terminal with no private input, run

```sh
node --import tsx --input-type=module -e "import {syntheticClips} from './eval/fixtures.ts';console.log(JSON.stringify(syntheticClips()[0].sample))"
```

- `audio` is a relative path inside the manifest folder to one raw signed 16-bit little-endian, mono, 16 kHz PCM utterance. Exclude padding silence beyond the natural clip. Each arm gets the same samples. Do not include WAV headers. Silence is valid. Segment multiple turns before replay.
- Give each speaker and session a stable pseudonymous ID across the dataset. Assign connected speakers and sessions together to `tune` or `held-out` before tuning. A shared microphone session belongs entirely to one split. Reuse exactly that assignment across routes. Overlap, duplicate files and escaping paths fail the run.
- Label `reference`, actual `languages` (base codes), intended `recipient`, scenario, and context independently of the prediction. Include Gulf Arabic, English, mixed speech and genuine other languages. Record the number of people in the bubble, summoning and busy state, Orbit follow-up duration, question state and seconds since a real answer (null if none). Supply `expected` hints independently of the reference, or `fixed` if applicable.
- Capture provider observations for `current` (today’s settings), `hints`, `strict` (only where supported) and `checked` (non-strict hints with transcript filtering). Capture independently under the approved data policy. Label each partial and final hypothesis for wrong language against the recording, including script substitutions. Preserve optional token metadata. An omitted strict arm contributes no result. Compare strict on the same supported subset.
- Each trace can include the recorded decision, whether the Brick actually answered, measured end-to-end milliseconds from last speech to disposition, and all billed usage components. Each component has units, USD per unit and the published source URL. Include all applicable hearing and decision costs. Leave missing measurements absent. Never use processor time on synthetic replay as service latency.

## Replaying observations

An authorized collector can use `capture(pcm, label, variant, connect, signal)` from [capture.ts](capture.ts) with the same PCM per arm. Supply a connector factory for the permitted adapter, model and request settings. The hook paces frames through worker recognition, waits for asynchronous results, and returns private, unannotated hypotheses in memory. It has no credentials or default connector. Skip unsupported strict requests. Label the hypotheses independently. For the checked comparison, keep the same non-strict observations and apply the candidate transcript rule through the hearing hook. The collector supplies cancellation and tracks usage separately. See the asynchronous connector test in [checks.ts](checks.ts).

```sh
npm run --silent eval:voice -- tune baseline /private/baseline/set.jsonl example-adapter example-model none
npm run --silent eval:voice -- held-out fake /private/synthetic/set.jsonl scripted synthetic scripted
```

The offline path drives the real worker `Recognition` with the PCM, a recorded recognizer, game attention and the client draft reducer. It replays the hypotheses captured for each configuration. Changing a label cannot generate a new transcription. The baseline automatically accepts eligible finals. Other routes replay the recorded decision, with errors and timeouts held privately. A missing decision measurement fails the run. Record an explicit review result for an abstention. Never pair a route’s reply, delay or usage with another route. Use one of the fixed route names in [corpus.ts](corpus.ts). No speech or decision endpoint is configured by this tool.

For an integrated run, pass a `Run` to `score`. The callback receives the matched clip, variant and trace. The `Pipeline.hearing` hook accepts synchronous recognizer fixtures. The `Decide` hook receives only the five allowed fields, never the reference, expected recipient, speaker or session. Await the actual chat return in an integrated run and record publication and answer independently. The offline publication proxy is a client send action. The fixture emits one partial per audio frame and flushes remaining partials at completion. It does not simulate network timing.

Select candidate rules and deadlines on `tune` only. Freeze the adapter, settings, decision route and rule before opening held-out scores. Only compare routes with equivalent coverage. Wrong-language rates use clips with a visible preview or a nonempty worker final respectively. Affected clips count once per metric. Check prompt losses alongside those rates to catch filters that suppress everything. Reply rates exclude unknown replies and report their count. Median and p95 use nearest rank. Cost divides the sum of actual units times the published rate by total clip hours. Missing costs and empty denominators produce null.

No historical chat, raw audio, private manifests, transcript-level traces or credentials belong in Git, CI, screenshots or review comments. Use only approved routes and processing scopes. Publish aggregate reports only.
