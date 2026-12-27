<script lang="ts">
    import { onDestroy } from "svelte";
    import { readable, type Readable } from "svelte/store";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { readWaitsForWord, type BotHeld, type WaitsForWord } from "../../Bots/BotHeld";
    import { replyLimitTime } from "../../Bots/BotReplyLimit";
    import { openUsagePage } from "../../Bricks/OpenUsage";
    import { openBrickMind, openBrickPage } from "../../Bricks/Templates/OpenBrick";
    import UsedUpButtons from "./UsedUpButtons.svelte";
    import { IconChevronRight, IconTrash } from "@wa-icons";

    /**
     * The card for a goal or task that waits for usage (words and look approved 27 Dec 2026): its name, which opens it on its
     * Brick's page, one line on why, how far it got and when it goes on, then "Ask for more" and "Use my own AI account".
     * One whose Brick has moved to an AI account of its owner's waits for their word: it says so and offers "Go on", for as
     * long as it waits. Only its owner is in this chat.
     *
     * The same card says "looks less often for now" (Universe AI's monthly total, approved 26 Dec 2026): not a wait, so
     * it keeps that drawing, with the task, what still works and the ways out.
     */
    export let held: BotHeld;
    /** A deleted notice shows nothing of the task, as any deleted message */
    export let deleted: Readable<boolean> = readable(false);

    $: text = $LL.chat.brick.usage.goals;

    /** A tap's own key: the same tap sent twice is one run */
    const newTapKey = (): string =>
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

    // Past its time the card says only what was so: no buttons. It turns over by itself in an open chat
    let now = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    $: ahead = Date.parse(held.resumesAt) > now;
    $: wakeAt(Date.parse(held.resumesAt));
    function wakeAt(at: number) {
        clearTimeout(timer);
        if (at > Date.now()) timer = setTimeout(() => (now = Date.now()), Math.min(at - Date.now() + 50, 2 ** 31 - 1));
    }
    onDestroy(() => clearTimeout(timer));

    // The runs a day are their own limit: more replies would not raise it, so only the person's own account is offered there
    $: canAsk = held.figures?.reason !== "day_full";

    type Words = typeof $LL.chat.brick.usage.goals;
    function why(figures: BotHeld["figures"], text: Words): string {
        if (!figures) return text.cardWhyNow();
        if (figures.reason === "share_full") {
            return text.cardWhyShare({ used: figures.used + figures.held, share: figures.share });
        }
        if (figures.reason === "day_full") return text.cardWhyDaily({ used: figures.used, max: figures.share });
        return figures.chatLeft > 0 ? text.cardWhyRoom() : text.cardWhyUsed();
    }
    /** The month's end, "1 January": the month Orbit counts is a UTC one */
    function monthEnd(iso: string, language: string): string {
        const of = language.startsWith("en") ? "en-GB" : `${language}-u-ca-gregory`;
        return new Intl.DateTimeFormat(of, { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(iso));
    }
    let showTask = false;
    /** The Brick's own words, ended as a sentence so the time can follow them */
    const sentence = (words: string) => (/[.!?…؟]$/.test(words) ? words : `${words}.`);
    $: tasks = [{ words: held.words, itemId: held.itemId }, ...(held.more ?? [])];

    // Which of its tasks wait for their word, read from Orbit: a tap here, or elsewhere, ends that
    let forWord: Record<string, WaitsForWord> = {};
    let account = "";
    let going: Record<string, boolean> = {};
    let started: Record<string, boolean> = {};
    let problem = "";
    function readItems() {
        if (!held.itemId) return;
        botApiService
            .getBrickItems(held.botId)
            .then((value) => {
                forWord = readWaitsForWord(value);
                const first = tasks.find((task) => task.itemId && forWord[task.itemId])?.itemId;
                if (first) account = forWord[first].account;
            })
            .catch((e) => console.warn("Could not read whether a task waits for your word", e));
    }
    readItems();
    $: yours = tasks.some((task) => task.itemId && (forWord[task.itemId] || started[task.itemId]));
    function goOn(itemId: string) {
        const waits = forWord[itemId];
        if (!waits || going[itemId] || started[itemId]) return;
        going = { ...going, [itemId]: true };
        problem = "";
        botApiService
            .tapBrickItem(held.botId, itemId, "run", newTapKey(), waits.key)
            .then(() => (started = { ...started, [itemId]: true }))
            .catch((e) => {
                console.warn("Could not go on with the task", e);
                const code = (e as { code?: unknown } | null)?.code;
                // Moved to another account meanwhile: the card names that one now, and waits for a word for it
                if (code !== "account_changed") {
                    problem = code === "busy" ? $LL.chat.brick.goals.runBusy() : $LL.chat.brick.goals.tapFailed();
                }
                readItems();
            })
            .finally(() => (going = { ...going, [itemId]: false }));
    }

    let asking = false;
    let failed = false;
    let askedAt: string | undefined = undefined;
    let askedEarlier = false;
    // On their own AI account it waits for their word, so no time is promised
    let ownAccount = false;
    // An ask still open from before (another device, a reload): said, not asked again. One answered while they are still out can
    // be asked again, so it is read again when they come back to the window
    function readAsked() {
        // One that looks less often has no ask to read
        if (held.slow) return;
        // What showed as asked before Orbit was read: only that is taken back, never an ask made meanwhile
        const before = askedAt;
        botApiService
            .getMyUsage()
            .then((usage) => {
                const own = (usage as { goals?: { ownKeyBricks?: { id?: unknown }[] } } | null)?.goals?.ownKeyBricks;
                ownAccount = own?.some((brick) => brick.id === held.botId) === true;
                const chat = (usage as { chat?: { asked?: unknown; canAskForMore?: unknown } } | null)?.chat;
                if (chat?.asked === true) askedEarlier = true;
                else if (chat?.asked === false && chat.canAskForMore === true) {
                    askedEarlier = false;
                    if (askedAt === before) askedAt = undefined;
                }
            })
            .catch((e) => console.warn("Could not read whether more was already asked", e));
    }
    readAsked();
    function askForMore() {
        if (asking || askedAt || askedEarlier) return;
        asking = true;
        failed = false;
        botApiService
            .askForMoreUsage("replies")
            .then((answer) => {
                const at = (answer as { askedAt?: unknown }).askedAt;
                askedAt = typeof at === "string" ? at : new Date().toISOString();
            })
            .catch((e) => {
                console.warn("Could not ask for more", e);
                failed = true;
            })
            .finally(() => (asking = false));
    }
</script>

<svelte:window
    on:focus={() => {
        readAsked();
        readItems();
    }}
/>

{#if $deleted}
    <p class="mx-3 mb-3 py-2 px-2 m-0 text-xs flex items-center italic gap-2 opacity-50" data-testid="botHeldDeleted">
        <IconTrash font-size={12} />
        {$LL.chat.messageDeleted()}
    </p>
{:else}
    <div class="held mx-3 mb-3 flex flex-col" data-testid="botHeldCard">
        {#if held.slow}
            <b class="title" dir="auto">
                {ahead ? text.slowTitle({ brick: held.botName }) : text.slowWas({ brick: held.botName })}
            </b>
            {#if ahead || showTask}
                <p class="words" class:short={!showTask} data-testid="botHeldTask"><bdi>“{held.words}”</bdi></p>
            {/if}
            {#if ahead}
                <p class="line" dir="auto">{text.slowWhy()}</p>
                <p class="ok" dir="auto" data-testid="botHeldChat">✓ {text.slowChat()}</p>
                <p class="next" dir="auto">{text.slowNext({ date: monthEnd(held.resumesAt, $locale) })}</p>
            {:else}
                <p class="line" dir="auto">{text.slowOver({ date: monthEnd(held.resumesAt, $locale) })}</p>
            {/if}
            <div class="btns">
                {#if ahead}
                    <PageButton tall go testId="botHeldKey" on:click={() => openBrickMind(held.botId, "pick-model")}>
                        {text.useOwnKey()}
                    </PageButton>
                    <PageButton tall testId="botHeldUsage" on:click={() => openUsagePage()}
                        >{text.viewUsage()}</PageButton
                    >
                {/if}
                <PageButton tall testId="botHeldSee" on:click={() => (showTask = !showTask)}>
                    {showTask ? text.hideTask() : text.seeTask()}
                </PageButton>
            </div>
            {#if ahead}
                <p class="note" dir="auto">{text.cardOwnKey()}</p>
            {/if}
        {:else}
            {#if !ahead && !yours}
                <b class="title" dir="auto">{text.waited({ brick: held.botName })}</b>
            {/if}
            {#each tasks as { words, itemId }, index (index)}
                <div class="named">
                    <button
                        class="task"
                        type="button"
                        data-testid="botHeldTask"
                        on:click|stopPropagation={() => openBrickPage(held.botId, { backToChat: true })}
                    >
                        <span dir="auto">{words}</span>
                        <IconChevronRight class="rtl:-scale-x-100" aria-hidden="true" />
                    </button>
                    <!-- With two or more, each has its own -->
                    {#if tasks.length > 1 && itemId && (forWord[itemId] || started[itemId])}
                        <button
                            class="go small"
                            type="button"
                            data-testid="botHeldGoOn"
                            disabled={going[itemId] || started[itemId]}
                            on:click={() => goOn(itemId)}
                        >
                            {started[itemId] ? $LL.chat.brick.goals.runStarted() : text.goOn()}
                        </button>
                    {/if}
                </div>
            {/each}
            {#if yours}
                <p class="line" dir="auto">
                    {text.cardWaitingForYou()}
                    {#if held.status}<bdi>{sentence(held.status)}</bdi>{/if}
                    {text.cardOnYourAccount({ account })}
                </p>
                {#if tasks.length === 1 && held.itemId}
                    <button
                        class="go"
                        type="button"
                        data-testid="botHeldGoOn"
                        disabled={going[held.itemId] || started[held.itemId]}
                        on:click={() => held.itemId && goOn(held.itemId)}
                    >
                        {started[held.itemId] ? $LL.chat.brick.goals.runStarted() : text.goOn()}
                    </button>
                {/if}
                {#if problem}<p class="line" role="status">{problem}</p>{/if}
            {:else if ahead}
                <p class="line" dir="auto">
                    {text.cardWaiting({ why: why(held.figures, text) })}
                    {#if held.status}<bdi>{sentence(held.status)}</bdi>{/if}
                    {#if !ownAccount}{text.cardNext({ when: replyLimitTime(held.resumesAt, $locale) })}{/if}
                </p>
                {#if canAsk}
                    <UsedUpButtons
                        {askedAt}
                        {askedEarlier}
                        {asking}
                        {failed}
                        onAsk={askForMore}
                        second={{
                            label: $LL.chat.usedUp.ownAccount(),
                            onPress: () => openBrickMind(held.botId, "pick-model"),
                            testId: "botHeldKey",
                        }}
                    />
                {:else}
                    <button
                        class="own"
                        type="button"
                        data-testid="botHeldKey"
                        on:click={() => openBrickMind(held.botId, "pick-model")}
                    >
                        {$LL.chat.usedUp.ownAccount()}
                    </button>
                {/if}
            {:else}
                <p class="line" dir="auto">{text.waitedFrom({ when: replyLimitTime(held.resumesAt, $locale) })}</p>
            {/if}
        {/if}
    </div>
{/if}

<style>
    .held {
        gap: 8px;
        padding: 12px;
        border-radius: 16px;
        color: #fff;
        background: linear-gradient(160deg, rgba(31, 28, 47, 0.96), rgba(20, 18, 30, 0.97));
        box-shadow: 0 0 0 1px rgba(245, 166, 35, 0.45);
        overflow-wrap: anywhere;
    }
    p {
        margin: 0;
    }
    .title,
    .task {
        font-size: 14px;
        line-height: 19px;
    }
    .line {
        font-size: 13px;
        line-height: 18px;
        color: rgba(255, 255, 255, 0.75);
    }
    .named {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .go {
        width: 100%;
        min-height: 44px;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        background: linear-gradient(90deg, #8629fc, #4156f6);
        color: #fff;
        font-size: 14px;
        font-weight: 700;
        cursor: pointer;
    }
    .go:disabled {
        cursor: default;
        opacity: 0.7;
    }
    .go.small {
        flex: none;
        width: auto;
        min-height: 36px;
    }
    .task {
        display: flex;
        align-items: center;
        flex: 1;
        min-width: 0;
        gap: 4px;
        width: 100%;
        min-height: 32px;
        margin: 0;
        padding: 0;
        border: 0;
        background: none;
        color: #fff;
        font-weight: 700;
        text-align: start;
        cursor: pointer;
    }
    .task span {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        overflow: hidden;
    }
    .task :global(svg) {
        flex: none;
    }
    .ok {
        font-size: 13px;
        color: #6fdc8c;
    }
    .next {
        font-size: 13px;
        font-weight: 700;
    }
    .words {
        padding: 8px 10px;
        border-radius: 10px;
        background: rgb(0 0 0 / 0.3);
        font-size: 13px;
        line-height: 1.4;
        white-space: pre-wrap;
    }
    .words.short {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        overflow: hidden;
    }
    .btns {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }
    .note {
        font-size: 12px;
        line-height: 16px;
        color: rgba(255, 255, 255, 0.5);
    }
    .own {
        width: 100%;
        min-height: 44px;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
        font-size: 14px;
        font-weight: 700;
        cursor: pointer;
    }
</style>
