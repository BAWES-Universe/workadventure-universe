# Voice bridge v1

The contract between the bot server and the voice worker. `schema.json` is the exact shape (JSON Schema 2020-12);
the worker checks every message it receives against it, and the integration test checks every message in both
directions. `src/protocol.ts` and `bots/voice/protocol.ts` mirror it as TypeScript types.

## Transport

* The bot server connects to `ws://<worker>/bridge?botId=<id>`, with `Authorization: Bearer <secret>` when the worker has a secret.
* One socket per bot. Text frames, one JSON object each. Every message has `type` and `sessionId` (and `ts`, epoch ms).
* A session is one bot in one bubble. Sessions live and die with the socket: when it closes, everything it owned is closed.
* Audio never goes over this socket. People reach the worker over WebRTC; the setup data (offer, answer, ICE
  candidates) is relayed through it, from the game's own private events.

## Words

* **lane**: one person's audio connection in a session. Two people in a bubble are two lanes of one session.
* **epoch**: a number the bot server gives each path it starts, from one counter for the whole bot: a connection with
  a person, or the room. All messages about that path carry it. The worker keeps only the newest; anything with an older
  epoch is stale and dropped.
* **room**: the bot's own LiveKit participant for a bubble that the game moved to LiveKit. One per session.

## Messages

Bot server to worker: `session.open` (optionally naming the bubble's providers, see Providers), `lane.open`, `lane.signal` (the person's offer or candidates), `lane.close`,
`mode.set`, `bot.say`, `bot.retract`, `voice.stop`, `session.end`, and for LiveKit `room.join` (the address and the token the
game made for the bot's identity), `room.people` (whose microphone the bot may subscribe to, with their modes; replaces the
earlier list) and `room.leave`. `recognition.terms` replaces the names the hearing is asked to expect (see Providers).

Worker to bot server: `session.start` (session accepted; `features` names what this worker can do beyond the first version of
the bridge, see "A reply for one person alone" and "Ending a session"), `participant.join` (audio is connected both ways),
`participant.leave`, `lane.signal` (the answer), `playback.progress`, `engine.status` (with `room` while in a room), `mode.ack`
(a `mode.set` that carried a `requestId` is applied: the path that carries the person's audio, `lane`, `room` or `none` yet, and its epoch),
`room.state` (`connected`, or `closed` / `failed` when the connection ended without being asked to), `user.speech_started`,
`user.partial`, `user.turn` (what the worker heard a person say, see Recognition), `provider.ok` and `provider.failed` (how a
call to a speech provider went, see Providers), `error`.

Errors that name a lane (`participantId`, `epoch`): `stale_epoch` (message for an old or unknown lane, dropped),
`at_capacity` (too many connections: the bot server hangs up that person), plus `invalid_message`, `no_session`, `internal`.
Errors with no lane and no room (`at_capacity` on `session.open`, `no_session`) are about the whole session: the bot server
forgets that session, tells whoever was waiting on it to disconnect, and the next start opens a new one.

## Modes (per lane)

| mode | worker takes the person's microphone | worker plays the bot to the person |
|---|---|---|
| `talk` | yes | yes |
| `listen_only`, `type_and_listen` | no | yes |
| `speak_and_read` | yes | no |
| `off` | no | no |

A microphone packet that is not permitted is dropped before it is decoded (`frames_gated`). Changing the mode never reconnects.

## Rules

1. Only committed segments are spoken (`committed: true` is required).
2. Playback is not hearing: `playback.progress` says how much audio was sent, never which words were heard.
3. One current path. A newer epoch closes the old path first and the old path receives and sends nothing from then on:
   a newer lane replaces the person's older lane, `room.join` replaces every older lane (`participant.leave` with reason
   `superseded`), and `lane.open` replaces an older room.
4. Audio only. The worker answers the audio of an offer and rejects video (an offer with no audio line is answered too, and the person is asked to add one with a transceiverRequest and offer again, so they can hear the bot with no microphone); it ignores whatever else a person sends. In a
   room it publishes one microphone track and subscribes to nothing but the microphone of the people in `room.people`
   (never a camera, a screen, screen-share audio, or a bot's track).
5. Fixed audio maths: 24 kHz mono s16 is 960 bytes per 20 ms, never 1920. Real-time pacing, one frame at a time, nothing buffered ahead.
6. If the worker is down or refuses, people's own calls are untouched; only the bot's voice is missing.

## Recognition

The worker turns a person's permitted microphone audio into words through the recognizer of the bubble's provider (see
Providers; `src/recognizer.ts` is what a provider's connector implements, and tests use `FakeEars`). It only ever sees the audio of people whose mode listens (`talk`, `speak_and_read`),
on the current path, one person at a time. A stretch of speech starts at the first words and ends at a pause. Messages carry
the person's `participantId`, the path's `epoch`, and a `turnId` that ties one stretch together:

* `user.speech_started`: a person started speaking: sent once per stretch, when it has as much voiced audio as the barge-in setting (`VOICE_BARGE_IN_MS`) or its first words come through, whichever is first. A click or a cough that is neither gets no `user.speech_started`; its stretch still ends with `user.turn` `cleared`. It and `user.turn` carry `startedMsAgo`: how long before the message was sent the person's voice was first heard in the stretch, so the bot server knows when they began, not when it was told. A spoken yes counts only if it began after the question was heard whole; a worker that leaves `startedMsAgo` out gets no spoken yes counted from live speech (the question is asked again, and its card can be tapped).
* `user.partial`: all the words so far, replacing the last. For that person's eyes only: the bot server shows them to that
  person as a private event and to nobody else.
* `user.turn`: how the stretch ended.
  * `final`: every word came through. The bot server hands it back to the person's own game, which sends it as their own
    chat line with the bot and `turnId` named on it (`SpaceMessage.spoken`). The bot answers that line once.
  * `lost`: the words so far did not all come through (`reason`: `cap` the longest stretch was reached, `gap` audio was missing
    from the middle, `path` the connection was dropped or replaced, `stopped` the bot's voice was stopped, `provider` the recognizer
    gave up). They are only offered back to the person (Edit, Send, Discard); nothing is ever sent for them.
  * `cleared`: nothing to keep (no words, or the person stopped being heard on purpose: muted, a mode that does not listen).

`user.turn` also carries `speech`: whether the speech detector (the one behind the pause, `src/speechObserver.ts`) heard a
person's voice in that stretch's audio. `heard`: it did. `none`: it had all of that audio and heard none. `unknown`: it is
off, failed, had no view of this person or of part of the audio, or did not answer within
`VOICE_SPEECH_EVIDENCE_TIMEOUT_MS`; `cleared` stretches are always `unknown`. A worker from before leaves it out, which
means `unknown`. It only records: what goes to the hearing, what becomes a line and when the bot stops talking are the same
whatever it says. The bot server uses it for one thing: a spoken yes to a question asked out loud before an action counts
only with `heard`, or from a worker that never sends the field. The message waits for the detector only while the detector still has some of that audio to get through,
and never past a later message about the same person or the end of their being heard. `POST /hear` answers with the same
`speech` field beside `text`, for the held clip. `POST /speech` (`{ audio }`, as for `/hear`) answers `{ speech }` alone: no
recognition provider is asked and nothing is paid. The bot server uses it for a yes said into a linked device.

The longest stretch is `VOICE_MAX_UTTERANCE_SECONDS` (default 180) of audio. At it the worker stops, offers the words back and
takes nothing more until the person pauses. A `final` that arrives for a path the bot server has since replaced is not sent either:
it is offered back as `lost` with reason `path`. No audio is kept: it goes to the recognizer as it arrives and is dropped.

## Ending a session

`session.end` closes the session. What it still had to report goes out first, in this order: every stretch of speech that was
open is ended as `user.turn` with outcome `cleared` and the `audioMs` it took (the hearing provider took that audio, so it is
still booked), then every reply still playing ends with its `playback.progress`, then `session.ended`, which is the last message
for that session. A worker that names `session.ended` in `session.start` `features` sends it; a bot server that is switching
off keeps the link open until it has come (or a short wait ends), so the usage of the last moments is not lost. A worker from
before does not send it, and the bot server does not wait for it.

## Speaking and being talked over

`bot.say` carries one committed segment: the words the bot server has checked and chosen to say (the chat has the reply in
full; this is the spoken version, see `bots/voice/SpokenText.ts`). `maxMs` is the longest it may play; the worker never plays
longer than `VOICE_MAX_REPLY_SECONDS`. Segments play one at a time, in order. `playback.progress` ends each with a `reason`:

* `completed`: all of it was sent. `limit`: it reached its longest time. `retract`, `voice_stop`, `mode`, `lane_loss`, `rejected`: as before.
* `provider`: the speech provider failed or went quiet (see Providers). What had already arrived was played; the rest is only in the chat.
* `barge_in`: a person the bot hears spoke over it. The segment playing stops within a frame, everything queued behind it is
  dropped (each ends with `barge_in` and `playedMs: 0`), and nothing resumes by itself. This is decided in the worker, from the
  person's permitted microphone audio, with no round trip to the bot server: speech counts after `VOICE_BARGE_IN_MS` of voiced
  audio, so a click or a cough does not stop it. It stops the voice for everyone in the bubble; it cancels nothing but audio.
  The bot server marks the message when `playedMs` is more than zero.

* `private`: the reply was for one person alone, and a path it would go out on reaches other people too (see below).

### A reply for one person alone

`bot.say` may carry `onlyFor`: the participant id of the one person the reply is for (game #1993: a reply written for
someone who was alone with the bot holds what the two of them share). Its audio then goes out only on a path that reaches
that person and nobody else, checked for every frame, by the speaker and again by the path itself:

* **Lanes.** The frames are written to that person's own connection and to no other. Someone whose connection opens while
  the reply plays is sent none of it, and the reply goes on for its person. If their connection is replaced, the rest goes
  to the new one.
* **A room.** The bot has one track there, and everyone connected to the room can take it. So the reply is said into the
  room only while nobody else is in the bubble: `room.people` names that person alone, and they are the one other
  participant connected. With anyone else named or connected it is not said: it ends with reason `private` and
  `playedMs: 0`, and the provider is not asked for it. When someone else walks in while it plays, it stops within a frame
  with reason `private`, and what the bot's track still held is dropped at once.

  `room.people` is the first guard, and the bot server sends it the moment the game says someone joined the bubble, which
  is before that person can connect to the room. The room's own list is the second guard (another bot, anyone the bot
  server never named), and it cannot be the only one: the media server tells a participant about a newcomer who sends
  nothing a few seconds late (LiveKit batches those updates), and the newcomer takes the bot's track meanwhile.

The worker names `say.onlyFor` in `session.start` `features`. Unknown fields are ignored, so a worker from before would say
such a reply to the whole bubble: the bot server sends `onlyFor` only to a worker that named the feature, sends nothing for
one person alone before `session.start` has arrived, and gives a worker from before such a reply only while its person is
alone with the bot (and takes it back when someone walks up).

The speech itself comes from the bubble's speech connector (see Providers), which hands the reply over in pieces as the
provider makes it. The first piece plays at once; the worker does not wait for the whole reply. Because of that, `totalMs`
in `playback.progress` is the audio made so far, and is only complete on the message that ends the segment (it is left out of
the in-progress ones until the provider is done). The worker reads ahead of playback, but never further than the reply may play
(`maxMs`, `VOICE_MAX_REPLY_SECONDS`), and when the reply is cut for any reason it closes the provider call. A speech provider that
sends nothing for `VOICE_SPEECH_TIMEOUT_SECONDS` (default 15) counts as failed.

## Providers

Each bubble picks its own hearing and speaking provider. `session.open` may carry, all optional:

* `recognition`: `{ adapter, model, key?, endpoint?, region?, language?, terms? }`, who hears the people in this bubble. `terms` is up to 16
  names of at most 64 characters (the bot's own name first, then the other voice bots' in the bubble): the hearing provider is asked to expect
  them and spell them as written, so "Nora" said in Arabic is not heard as "نورا" and the bot answers when called (#1864). Names only, never
  anything a person said. A later `recognition.terms { terms }` replaces the list (another voice bot came or went); a stretch of speech that is
  already open keeps the names it started with.
* `speech`: `{ adapter, model, voiceId, key?, endpoint?, region?, language? }`, who speaks for the bot in this bubble.
  `key` is left out only for a speech server on a person's own computer that has none (`openai-compatible`, #1874); it is never an empty string.
* `expression`: `restrained`, `natural` or `expressive`, how much feeling the voice puts in (each connector maps it to what
  its provider offers). Handed to the speech connector with every reply.
* `turnSeconds`: a whole number from 5 to 3600, the longest stretch of one person's speech taken in this bubble (Orbit's voice limit, #1669).
  Without it `VOICE_MAX_UTTERANCE_SECONDS` applies.

`adapter` is the lowercase name Orbit stores (`soniox`, `elevenlabs`, `deepgram`, `cartesia`, `aws`, `azure`, `google`, `inworld`, `openai`, `ultravox`, `xai`, `zoom`...). The worker has a registry of
connectors by that name (`src/connectors.ts`); a provider is one small file implementing `RecognitionConnector` or
`SpeechConnector` and registered under its name. A bubble that names nothing gets the built-in test engine (a generated tone
for speech; no hearing unless the worker was given a test recognizer). The test engine is also registered as `fake`.
The settings are read when the session is created; a repeated `session.open` for a session that exists does not change them.
`bot.say` may carry `lang`; it goes to the speech connector (the bubble's `language` is used when it does not).

A **talking model** (game #1910) listens and speaks in one, such as OpenAI's `gpt-realtime-2.1`. A bot on one names the same
adapter and model for `recognition` and `speech` (`aws`, `azure`, `google`, `inworld`, `openai`, `ultravox`, `xai` or `zoom`, with the voice in `speech.voiceId`; for `azure` the model is the deployment name and the endpoint the person's own resource; for `aws` the key is the access key ID, a colon and the secret, and `region` the key's region; for `inworld` the model is the TTS model it speaks with; `ultravox` makes one call for each stretch and each reply; `zoom` hears English only), and nothing else changes: what
the person says still comes back as `user.turn`, the bot's own Mind still writes the answer, and `bot.say` still carries the
words to speak. The model is only used to hear and to read the answer aloud; it is never asked to answer by itself.

An adapter the worker has no connector for does not fail the session. Hearing: every stretch of speech ends as soon as it
starts (`user.turn` `cleared`, nothing to offer back), and the failure is reported. Speaking: every reply ends in text only,
with `playback.progress` reason `provider` and `playedMs: 0`, and the failure is reported. A provider call that fails part-way
ends that turn the same way: `user.turn` `lost` with reason `provider` and the words so far, or the reply stops with reason
`provider` after the audio that arrived.

The worker tells the bot server how each call went, so it can pass it on:

* `provider.ok { part, adapter }`. Speech: exactly one per spoken reply, sent when the reply ends (finished, or cut off after the
  provider had made audio). A reply that is cut before the provider made any audio is neither ok nor failed, and sends nothing.
  Recognition: one per stretch of speech the provider answered.
* `provider.failed { part, adapter, status?, rejected? }`. Exactly one for a call that failed. `part` is `recognition` or
  `speech`. `status` is the provider's HTTP status when it answered with one, and is left out for a timeout, a dropped connection,
  an unknown adapter or a failure with no status. `rejected` is `true` (otherwise left out) when the provider refused the key
  itself (401 or 403).

**Keys.** A key is held only for the provider call. It is never logged, never put in a counter, never in `engine.status`, `/stats`
or an `error`, and never in a report: the reports carry the adapter name and the status, not the provider's own words.
A connector gets it as a `Secret` that prints as `[secret]` however it is logged or serialised and calls `reveal()` only to
make the request.
