<script lang="ts">
    import { onDestroy } from "svelte";
    import type { BotReplyLimit } from "../../Bots/BotReplyLimit";
    import { replyLimitCardKind, replyLimitTime } from "../../Bots/BotReplyLimit";
    import { askedBotMakers, askedForMoreReplies, switchedToOwnKey } from "../../Bots/BotReplyLimitAsks";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { sendLogin } from "../../Utils";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { canOpenOrbit, openOrbitPage } from "../../../external-modules/admin-api/index";
    import { modalVisibilityStore } from "../../../Stores/ModalStore";
    import UsedUpButtons from "./UsedUpButtons.svelte";
    import { IconClock, IconEye, IconLogin } from "@wa-icons";

    /**
     * The fixed card a bot shows one person who reached a reply limit (#1159, mock approved 26 Oct 2026): when it
     * answers again in their own clock, and the way out that fits them. Only they see it; no AI wrote it.
     * A signed-in person out of Universe AI replies (approved 27 Dec 2026) asks for more first. The Brick's maker can also
     * use their own AI account: fixed steps, then a real test of the key, and the Brick moves to it only when they say so.
     */
    export let replyLimit: BotReplyLimit;

    $: kind = replyLimitCardKind(replyLimit);
    $: name = replyLimit.botName;
    $: time = replyLimitTime(replyLimit.resetsAt, $locale);
    $: askKey = `${replyLimit.botId}|${replyLimit.resetsAt}`;
    $: asked = $askedBotMakers.has(askKey);

    let asking = false;
    let askFailed = false;

    async function askMaker() {
        if (asking || asked) return;
        asking = true;
        askFailed = false;
        const key = askKey;
        await botApiService.askBotMaker(replyLimit.botId).then((done) => {
            asking = false;
            if (done) askedBotMakers.add(key);
            else askFailed = true;
        });
    }

    $: askedAt = $askedForMoreReplies.get(askKey);
    /** What is being waited on, so a second tap or a second return does nothing. */
    const busy = new Set<"more" | "test" | "switch">();
    let askingMore = false;
    let askMoreFailed = false;

    /** An ask still open from before (the card drawn again): Orbit knows of it, though not here when it was made. */
    let askedEarlier = false;
    async function readAsked() {
        const key = askKey;
        // What this card showed as asked before Orbit was read: only that is taken back, never an ask made meanwhile
        const before = $askedForMoreReplies.get(key);
        try {
            const usage = (await botApiService.getMyUsage()) as {
                chat?: { asked?: unknown; canAskForMore?: unknown };
            } | null;
            const chat = usage?.chat;
            if (chat?.asked === true) askedEarlier = true;
            else if (chat?.canAskForMore === true) {
                // Still used up and nothing waits: the ask was answered, so they can ask again
                askedEarlier = false;
                if (before && $askedForMoreReplies.get(key) === before) askedForMoreReplies.remove(key);
            }
        } catch {
            // Unknown: the button stays, and asking again finds the open ask
        }
    }
    const canBeAsked = replyLimit.limit === "universe-ai" && replyLimit.who !== "guest";
    if (canBeAsked) void readAsked();

    function onFocus() {
        void testKey();
        if (canBeAsked && ($askedForMoreReplies.has(askKey) || askedEarlier)) void readAsked();
    }

    async function askForMore() {
        if (busy.has("more") || askedAt || askedEarlier) return;
        busy.add("more");
        askingMore = true;
        askMoreFailed = false;
        const key = askKey;
        try {
            const answer = (await botApiService.askForMoreUsage("replies")) as { askedAt?: unknown };
            askedForMoreReplies.add(
                key,
                typeof answer?.askedAt === "string" ? answer.askedAt : new Date().toISOString()
            );
        } catch {
            askMoreFailed = true;
        } finally {
            busy.delete("more");
            askingMore = busy.has("more");
        }
    }

    /** "steps" and "works" are the two cards after "Use my own AI account". */
    let view: "limit" | "steps" | "works" = "limit";
    $: switched = $switchedToOwnKey.get(askKey);
    let ownKey: { id: string; name: string } | undefined;
    /**
     * The keys there were before AI keys was opened, while we wait for the person to come back from it.
     * Null when they could not be read, so no key can be told to be new.
     */
    let keysBefore: Set<string> | null | undefined;
    let switching = false;
    let switchFailed = false;

    /** AI keys was closed again before the keys from before it opened had been read. */
    let closedBeforeRead = false;

    async function openAiKeys() {
        keysBefore = undefined;
        closedBeforeRead = false;
        openOrbitPage("/admin/you/ai-keys");
        const keys = await botApiService.getMyAiKeys();
        keysBefore = keys ? new Set(keys.map((key) => key.id)) : null;
        if (closedBeforeRead) void testKey();
    }

    /**
     * Back from AI keys: the key just added is asked for a real answer. While AI keys is still open (the focus returns from
     * it, or from another tab) only a new key counts; once it is closed, with none added, the newest they have.
     */
    async function testKey() {
        const before = keysBefore;
        if (before === undefined || view !== "steps") return;
        try {
            const keys = await botApiService.getMyAiKeys();
            const added = before ? keys?.filter((one) => !before.has(one.id)).pop() : undefined;
            const key = added ?? (orbitOpen ? undefined : keys?.[keys.length - 1]);
            if (!key || busy.has("test")) return;
            busy.add("test");
            try {
                if ((await botApiService.checkMyAiKey(key.id)) && view === "steps") {
                    ownKey = key;
                    view = "works";
                }
            } finally {
                busy.delete("test");
            }
        } catch {
            // Orbit could not be asked: the steps stay, and coming back again asks again
        }
    }

    let orbitOpen = false;
    const unsubscribeOrbit = modalVisibilityStore.subscribe((visible) => {
        const closed = orbitOpen && !visible;
        orbitOpen = visible;
        if (!closed) return;
        if (keysBefore === undefined) closedBeforeRead = true;
        else void testKey();
    });
    onDestroy(unsubscribeOrbit);

    /** The goal or task of this Brick that stopped last and still waits, when there is one. */
    async function stoppedItem(botId: string): Promise<string | undefined> {
        // A Brick that keeps no goals or tasks has nothing to take up: moving it to the key is all there is to do
        const answer = (await botApiService.getBrickItems(botId).catch(() => undefined)) as
            | { items?: Array<{ id?: unknown; heldSince?: unknown }> }
            | undefined;
        const waiting = (answer?.items ?? []).filter(
            (item) => typeof item.id === "string" && typeof item.heldSince === "string"
        );
        waiting.sort((a, b) => Date.parse(b.heldSince as string) - Date.parse(a.heldSince as string));
        return waiting[0]?.id as string | undefined;
    }

    /**
     * Puts the Brick on the key. A Brick with no room is saved on its owner's own route; one that stands in a room is not
     * found there and is saved through the bot server, which also updates it where it stands.
     */
    async function moveToKey(botId: string, keyId: string) {
        try {
            await botApiService.changeMyBrick(botId, { aiProviderRef: keyId });
        } catch (error) {
            if ((error as { status?: number }).status !== 404) throw error;
            await botApiService.updateBot(botId, { aiProviderRef: keyId });
        }
    }

    async function goOn() {
        if (!ownKey || busy.has("switch")) return;
        busy.add("switch");
        switching = true;
        switchFailed = false;
        const key = askKey;
        const { id, name: account } = ownKey;
        try {
            const botId = replyLimit.botId;
            await moveToKey(botId, id);
            // Saved: the Brick is on their key from here, so the card says so whatever happens next
            switchedToOwnKey.add(key, account);
            const stopped = await stoppedItem(botId);
            // Takes up the run that was put off, with its work kept. If it can't be, it waits on its own card
            if (stopped) await botApiService.tapBrickItem(botId, stopped, "run", crypto.randomUUID()).catch(() => {});
        } catch {
            switchFailed = true;
        } finally {
            busy.delete("switch");
            switching = busy.has("switch");
        }
    }

    $: second =
        kind === "member"
            ? {
                  label: asked ? $LL.chat.replyLimit.asked() : $LL.chat.replyLimit.askMaker({ name }),
                  onPress: (): void => void askMaker(),
                  testId: "botReplyLimitAsk",
                  done: asked,
              }
            : canOpenOrbit()
            ? {
                  label: $LL.chat.usedUp.ownAccount(),
                  onPress: (): void => {
                      view = "steps";
                  },
                  testId: "botReplyLimitKey",
              }
            : undefined;
</script>

<svelte:window on:focus={onFocus} />

<div class="reply-limit mx-3 mb-3 flex flex-col" data-testid="botReplyLimitCard">
    {#if switched !== undefined || view === "works"}
        <div class="flex min-w-0 flex-col gap-0.5" data-testid="botReplyLimitKeyWorks">
            <b class="reply-limit-title" dir="auto">{$LL.chat.replyLimit.worksTitle()}</b>
            <p class="reply-limit-line m-0" dir="auto">
                {$LL.chat.replyLimit.worksLine({ account: switched ?? ownKey?.name ?? "" })}
            </p>
        </div>
        {#if switched === undefined}
            <button class="reply-limit-cta" disabled={switching} on:click={goOn} data-testid="botReplyLimitGoOn">
                {$LL.chat.replyLimit.goOn()}
            </button>
            <button class="reply-limit-plain" on:click={() => (view = "limit")} data-testid="botReplyLimitNotNow">
                {$LL.chat.replyLimit.notNow()}
            </button>
            {#if switchFailed}
                <span class="reply-limit-hint" role="status">{$LL.chat.replyLimit.switchFailed()}</span>
            {/if}
        {/if}
    {:else if view === "steps"}
        <div class="flex min-w-0 flex-col gap-1" data-testid="botReplyLimitSteps">
            <b class="reply-limit-title" dir="auto">{$LL.chat.replyLimit.stepsTitle()}</b>
            <p class="reply-limit-line m-0" dir="auto">{$LL.chat.replyLimit.stepsWho()}</p>
            <ol class="reply-limit-line reply-limit-steps m-0" dir="auto">
                <li>{$LL.chat.replyLimit.stepAccount()}</li>
                <li>{$LL.chat.replyLimit.stepKey()}</li>
                <li>{$LL.chat.replyLimit.stepPaste()}</li>
            </ol>
            <p class="reply-limit-line m-0" dir="auto">{$LL.chat.replyLimit.notASubscription()}</p>
        </div>
        <button class="reply-limit-cta" on:click={openAiKeys} data-testid="botReplyLimitOpenKeys">
            {$LL.chat.replyLimit.openAiKeys()}
        </button>
        <button
            class="reply-limit-plain"
            disabled={askingMore}
            on:click={() => {
                view = "limit";
                void askForMore();
            }}
            data-testid="botReplyLimitAskInstead"
        >
            {$LL.chat.replyLimit.askForMoreInstead()}
        </button>
    {:else}
        <div class="flex items-start gap-2.5">
            <IconClock class="reply-limit-icon" />
            <div class="flex min-w-0 flex-col gap-0.5">
                <b class="reply-limit-title" dir="auto">
                    {#if kind === "member" || kind === "maker"}
                        {$LL.chat.replyLimit.titleUniverseAi()}
                    {:else if kind === "guest"}
                        {$LL.chat.replyLimit.titleGuest()}
                    {:else}
                        {$LL.chat.replyLimit.titleBot({ name })}
                    {/if}
                </b>
                <p class="reply-limit-line m-0" dir="auto">
                    {#if kind === "member" || kind === "maker"}
                        {#if replyLimit.noTime}
                            {askedAt || askedEarlier ? "" : $LL.chat.replyLimit.needMore()}
                        {:else if askedAt || askedEarlier}
                            {$LL.chat.replyLimit.backAtAsked({ time })}
                        {:else}
                            {$LL.chat.replyLimit.backAt({ time })}
                        {/if}
                    {:else if kind === "guest"}
                        {$LL.chat.replyLimit.lineGuest({ time })}
                    {:else}
                        {$LL.chat.replyLimit.lineBot({ name, time })}
                    {/if}
                </p>
            </div>
        </div>
        {#if kind === "member" || kind === "maker"}
            <UsedUpButtons
                {askedAt}
                {askedEarlier}
                asking={askingMore}
                failed={askMoreFailed}
                onAsk={() => void askForMore()}
                {second}
                secondFailed={askFailed ? $LL.chat.replyLimit.askFailed() : undefined}
            />
        {:else if kind === "guest"}
            <button class="reply-limit-cta" on:click={sendLogin} data-testid="botReplyLimitSignIn">
                <IconLogin />{$LL.chat.replyLimit.signIn()}
            </button>
        {/if}
    {/if}
    <span class="reply-limit-who"><IconEye />{$LL.chat.replyLimit.onlyYou()}</span>
</div>

<style>
    /* The approved limit card: the chat's ink, a soft violet ring, one gradient button. */
    .reply-limit {
        gap: 8px;
        padding: 12px;
        border-radius: 16px;
        color: #fff;
        background: linear-gradient(160deg, rgba(31, 28, 47, 0.96), rgba(20, 18, 30, 0.97));
        box-shadow: 0 0 0 1px rgba(167, 139, 250, 0.22), 0 0 24px -12px rgba(134, 41, 252, 0.55);
        overflow-wrap: anywhere;
    }
    .reply-limit :global(.reply-limit-icon) {
        width: 20px;
        height: 20px;
        flex: none;
        margin-top: 1px;
    }
    .reply-limit-title {
        font-size: 14px;
        line-height: 19px;
    }
    .reply-limit-line {
        font-size: 13px;
        line-height: 18px;
        color: rgba(255, 255, 255, 0.75);
    }
    .reply-limit-cta {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        width: 100%;
        min-height: 44px;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        background: linear-gradient(90deg, #8629fc, #4156f6);
        box-shadow: 0 8px 24px -10px rgba(134, 41, 252, 0.7);
        cursor: pointer;
    }
    .reply-limit-cta :global(svg) {
        width: 18px;
        height: 18px;
    }
    .reply-limit-cta:disabled {
        cursor: default;
    }
    .reply-limit-plain {
        width: 100%;
        min-height: 44px;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        background: rgba(255, 255, 255, 0.08);
        cursor: pointer;
    }
    .reply-limit-steps {
        padding-inline-start: 18px;
        list-style: decimal;
    }
    .reply-limit-hint {
        font-size: 12px;
        color: #ffd9cf;
    }
    .reply-limit-who {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 11px;
        color: rgba(255, 255, 255, 0.5);
    }
    .reply-limit-who :global(svg) {
        width: 1.2em;
        height: 1.2em;
    }
</style>
