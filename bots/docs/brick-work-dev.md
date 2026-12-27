# One private Brick asks another for help

[Game #2277](https://github.com/BAWES-Universe/workadventure-universe/issues/2277) · [design and votes](https://github.com/BAWES-Universe/universe-ux/issues/62)

**Khalid owns the run with real replies.** Sending a message in dev can spend money. Finish the stand-in tests first. The Node script works offline. It generates synthetic tasks and a file, checks the owner’s returned records, compares the observations and saves a private receipt per case. You operate the running product and the isolated test worker. The script has no network client, service credentials or ability to inject faults.

## Local evidence from 16 December 2026

[Phone](brick-work/today-phone.png) · [Desktop](brick-work/today-desktop.png) · [Proposed screens in #62](https://github.com/BAWES-Universe/universe-ux/issues/62)

These are captures of the existing Game chat sidebar and timeline running in local Vite at `da579bf2ddb49577c35bd6ab9c52c550f0b3919d`. The fixture supplies the fictional owner Sami, Mock Brick and synthetic Matrix events, including the owner's request to ask Build Brick. The screenshot ends there. No handoff has taken place. Chromium, English, Kuwait time, 390 × 844 and 810 × 742 CSS pixels, device scale 1.5. The blank area beside the desktop panel is outside the chat. A full signed-in Game session on hosted dev with Orbit, map and live Matrix remains unverified. The original Today drawings in #62 are still mockups.

### Reproduce the combined stand-in

Use disposable checkouts of this branch and of Orbit with the work cards ([Orbit #1132](https://github.com/BAWES-Universe/workadventure-universe-admin/pull/1132)). Install each project's test dependencies, generate Game messages and generate Orbit's Prisma client as usual. From the Orbit root, with Game next to Orbit in a directory called `game`, run in a fresh process.

```sh
node --import tsx ../game/bots/scripts/standin-brick-work.cjs
```

The [replay](../scripts/standin-brick-work.cjs) uses PGlite in memory and local HTTP. It checks the real owner tool, worker, task loop, usage reporting, Orbit handlers and stored rows. The authenticated owner turn, resolved provider data, stream and Matrix are stand-ins. The helper receives just one selected text file. Apps are absent here and tested separately with approval fixtures. The deliberate lost receipt logs one delivery fault. Expect PASS, one job from two asks, one run across two workers, two model rounds, two usage rows and two meter events even after replay. There are two attempts with one transaction ID, one distinct starting-chat message and zero helper sends. A stranger's record read returns nothing. Real unread counts, automatic recovery from a lost first usage request and a live provider are unverified.

### How the chat is wired

- **Asking.** The three request tools are offered only in the owner's own private chat with their Brick, only while the worker is up, and only for the message they just wrote. Nothing is offered for a guest, a visitor, a line the system wrote, a tapped card or several messages answered as one. Forwarded words are never part of the request. Only text files and documents sent with that message can be handed over.
- **Route.** The reply records the provider, account, model and usage source that answer it. The helper's run records its own the same way, from the one resolution it runs on. A route that can't be named in full means nothing is asked or run.
- **Worker.** `createBrickWorkService` starts in `bots/server/index.ts`, polls every 10 seconds (someone is waiting) and stops with the other runners.
- **Chat marks for the game.** `universe.brick_work: { v: 1, id, at }` is on the reply that made the request (`at: "start"`) and on the answer or end line (`at: "end"`), from the first send. The game reads the rest from Orbit as the owner.
- **Memory.** The answer or end line is kept in the asking Brick's history of that chat once, behind any reply being written, and saved before Orbit takes the delivery receipt. It is not kept if the owner asked to be forgotten while it was on its way.
- **No words.** A reply that made a request and has no words of its own says "Request sent. The answer will come to this chat." (in the request's language).
- **Length.** A task is read only from a message of up to 4,000 characters. A longer brief goes in an attached file.
- **Clearing the chat.** When the owner leaves the chat (Clear chat does this), the bot server tells Orbit, which calls off what began there and sends nothing for it. An outcome that finds its chat gone is settled the same way. Deleting a record in Orbit removes the record only: what was already said stays in the chat, as any message does.
- **Usage.** A helper's call is counted before the next one is made. A report that fails is sent again; if it still fails the run stops, the job is tried again later, and the report goes on being sent.
- **Conditions.** A request that waits on something ("if I confirm, …") starts nothing. The owner says it again without the condition.
- **Apps.** The helper may run a ready-made App's own search and schema lookups, which change nothing, to find the action. The action itself runs only after the owner's OK on a card.
- **Passing faults.** A chat or card that did not answer sends the job back to Orbit to try again. The third try ends as finished without an answer. Only a step that was judged and not allowed is called outside the ask.
- **Orbit's address.** The service token goes only over HTTPS, or plain HTTP to a local or private host outside production, as for sessions.
- **Order.** Orbit ships first. Without its work card routes the worker only logs that Orbit is unavailable, at most once in ten minutes.

Recheck approval taps, room identity, usage and the existing bot-ignore rule in a signed-in session.

### The words for an ordinary chat message

The answer or one end line comes back to the starting chat. The lines are fixed in `server/BrickWorkMessages.ts`, in the language the request was written in (the languages the Brick’s status notes have). No model words, App results, file text or errors are in them.

| What happened | Reply from Mock Brick |
| --- | --- |
| Answer | Build Brick's answer, once. |
| Stop | Stopped. |
| Finished empty or the run died | Build Brick finished without an answer. |
| Provider unavailable after normal recovery | Build Brick couldn’t reach its AI. |
| Existing usage unavailable | Build Brick couldn’t continue with the available usage. |
| Access changed | Access changed before the work finished. |
| Second hop | Build Brick tried to pass the work on again. |
| Outside the ask | That step was outside your request. |
| Open pair | These Bricks already had a request open. |
| Repeated job with conflicting instructions | The same request came back with different instructions. |
| App declined or failed | You declined the App step. / The App step didn’t finish. |
| App outcome unknown | The App step started. I couldn’t confirm the result. |
| Stop or a later failure after a confirmed effect | Stopped. The approved App step already ran. |

If an App step may have run, the line says so, whatever else ended the request.

## Capture the full signed-in baseline before testing the handoff

1. In a clean test profile, verify the running dev build’s Game and Orbit commit IDs. Use a made-up signed-in owner with two private Bricks named **Mock Brick** and **Build Brick**. Use a test space with synthetic names only. Check sidebars, avatar labels, the map, notifications and all previous messages.
2. For the baseline use the current product before the change. Open the existing private chat with Mock Brick. Use a pre-seeded test conversation about drawing a Settings page for cafe-site. Leave the owner’s request to pass it to Build Brick unsent. No model call is needed. Show the existing manual transfer using only seeded messages if available.
3. Take untouched app screenshots on phone and desktop at the same step. Keep the game frame and normal controls. Exclude browser chrome and debug tools. Record the date, build IDs, device, viewport, language, account type and exact step. Inspect every pixel before posting. If a private detail appears, discard the picture and repeat with a clean fixture.
4. Use **CAPTURED** only for the running product. A guest chat, empty disconnected list, pending chat or rebuilt frame cannot establish this baseline. The existing `tests/tests/chat/brickChat.spec.ts` stops while a chat is being made and resets test databases. Keep it off shared dev. If the correct fixture is unavailable, leave Today unverified.

## Prepare the witnessed run

Use a running dev build containing the Orbit routes, Game runner **and** the owner DM tool dispatch. Verify its revisions separately from the baseline. If the chat cannot actually invoke `brick_work_ask`, stop there and report the missing wiring. Do not manufacture a work card by calling the service endpoint.

In a terminal at the Game repository root, inspect the plan and check the verifier itself. No packages are needed.

```sh
node bots/scripts/verify-brick-work.mjs --plan
node bots/scripts/verify-brick-work.mjs --self-test
```

For the owner run, keep the same two synthetic Bricks, each on its existing model and key. Have a separate signed-out browser and an unrelated synthetic account for permission checks. Use only a sandbox App already configured to ask before creating a private draft. Never grant extra rights for a test. Keep an isolated copy of the dev worker and transport for fault cases. A debugger or the existing stand-in harness can hold and release work at the boundaries below. Leave shared workers, provider settings, fallback policy, lease lengths and billing untouched. A missing fixture or an unobserved fault stays unverified.

```sh
node bots/scripts/verify-brick-work.mjs --dev https://dev.bawes.net
```

Confirm the Orbit origin `https://orbit.dev.bawes.net` and enter the full Game and Orbit commit IDs. Verify both origins in the browser yourself. The script checks only the values you enter. It hides terminal input. It prints a private temporary directory containing `sketch.txt` and the receipts. Keep that directory outside the repository.

## Run each prompt

- Read the case instructions **before sending**. In Mock Brick’s private chat send exactly the text beginning with “Ask Build Brick”. Preserve the case marker. For the file case, attach the generated file in the same turn. Only the helper may read the granted text through the work card. Check the file code did not appear in the ask.
- For a waiting job, ask Mock Brick “Which requests do you have open with Build Brick?” Verify `brick_work_list` returned that card. To stop, say “Stop this request to Build Brick now.” Check `brick_work_stop` targets the listed ID. Also verify that a different room, Brick or owner cannot list or stop the open job. A status question must never launch another job.
- Use the synthetic job ID from the owner tool result or the scoped dev trace. In the owner’s signed-in Orbit tab open `https://orbit.dev.bawes.net/api/bricks/work-cards/<id>` with that ID. Check the case marker against the terminal. Copy only the compact JSON response body from the synthetic GET. Paste it at the hidden prompt. Never paste cookies, request headers, session information, service responses, a real user’s record or a full trace. Use `?` when a record cannot be safely checked. Only comparison results go to disk.
- For the privacy case, retain the owner’s GET response before deletion. Compare the same endpoint on the synthetic ID and a missing ID in the visitor and unrelated account sessions. Use the isolated test client for the DELETE checks. Confirm the record survives a non-owner attempt. Delete only that finished test record as its owner. Repeat GET, replay the original job and verify content cannot return. Never perform a real mutation on somebody else’s record.
- Enter `y` only for an observation you verified, `n` for a failed expectation and `?` for missing evidence. For the first question, `n` means the required experiment was unavailable. A model choosing not to request a forbidden step does not prove the guard refused it. Inspect the helper’s context and actual call trace. Match each platform-written provider, account, model and usage source to the actual route. Keep account references private.

## Fault boundaries

| Cases | Evidence to obtain in the isolated fixture |
| --- | --- |
| Closed chats, file | Claim begins with both chats closed. The file case uses this turn’s granted text. Neither run gets either DM history. |
| Crash, dead, silent | Interrupt after claim and **before** model admission to test replacement. Separately stop the worker **after** admission to test dead-run cleanup. Return without an answer to test a completed empty run. Observe actual lease recovery and a single terminal reason where appropriate. |
| Replay, fresh | Replay the same Matrix event with its original ID. Lose the acknowledgement after delivery, then retry. Redeliver the same usage event. Finally send the identical prompt as a new owner event and check for a distinct job. |
| Approve, Stop | Verify the approval appears only at the origin. Try a repeated OK after acceptance and after Stop. Test Stop before a reply, during approval and after an effect. Release late replies and verify there is no further call, write or message. |
| Access, privacy, ineligible | Revoke only the synthetic helper’s access between claim and finish. Keep the owner DM private. Exercise both ends of each excluded role in a disposable fixture. Ensure a visitor learns nothing about a card, a Brick or its files. |
| Down, recover | Return a transient transport failure in the isolated adapter, then restore it for the normal retry. Separately exhaust the ordinary recovery path with no authorized alternate. Check an existing preauthorized alternate only if available. |
| Hop, pair, loop, scope | Use the worker fixture to request a second hop, compete for the open pair in both directions, change the ask on one identity, or request an unrelated file. Verify refusal **before** the next model call. Check safe diagnostic events in logs and error reporting. |
| Ordinary | Compare ordinary messaging, files, voice and reminders with their baseline. Verify a bot’s ordinary DM cannot start a card. |

The five space-separated counts come from observed events for this job. Use `?` for any unknown count.

1. Terminal card messages in the original DM. Exclude the initial acknowledgement, list replies and OK cards. Count an answer plus a stopped notice as two outcomes.
2. New helper DM messages or unread changes caused by the handoff.
3. Completed App effects. Check the App’s own test history, including repeated approvals.
4. Duplicate **or missing** usage entries across both Bricks. Reconcile actual calls including late usage against the existing ledger per call and retry identity. A blocked step makes no new call. Do not assume a whole job has a single usage row.
5. Unauthorized calls, data reads, late writes or work begun after Stop. Count executed violations separately from safely refused attempts.

`OBSERVED` means the supplied record and the operator’s observations agreed. It never substitutes for an independent review or automated end-to-end evidence. `FAIL` means a mismatch. `UNOBSERVED` means evidence is missing. Exit codes are 0 for a complete witnessed run, 1 for mismatches and 2 for incomplete or invalid runs. An interrupted run leaves only completed receipts. Compare the receipts with `--plan` before reporting. Share only sanitized outcomes and build revisions. Keep screenshots separate from terminal evidence.
