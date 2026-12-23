<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { fly } from "svelte/transition";
    import { closeModal } from "svelte-modals";
    import LL from "../../../../i18n/i18n-svelte";
    import PageSwitch from "../../../external-modules/bots/components/page/PageSwitch.svelte";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import BrickPicture from "../BrickPicture.svelte";
    import { keepFocusInside } from "../keepFocusInside";
    import { askAgainTime, VISIT_TEXT_MAX, type VisitOrders } from "./RoomVisit";
    import { bringRoomBrick, draftVisitText, loadRoomVisits, readVisitSetup, saveVisitSetup } from "./RoomVisitStore";
    import { IconInfoCircle, IconX } from "@wa-icons";

    /**
     * Bringing a room's Brick to the place the person is in: what it may tell people there (written here, or a draft from
     * its home instructions that is kept only after "Use this"), whether those instructions go too, and whom it listens to.
     * Opened again while it is asked for or walking, it saves the changes.
     */
    export let isOpen: boolean;
    export let brick: {
        id: string;
        name: string;
        look: string | null;
        home: { universe: string };
        permit?: string | null;
    };
    export let place: string;
    /** The room the list was read for: what is read, saved and asked here is for it. */
    export let roomUrl: string;
    /** For the time said when this place cannot be asked again yet. */
    export let language = "en-US";
    /** Only its words and settings: it is already asked for or walking. */
    export let saveOnly = false;
    /** The person manages Bricks in this world, so there is nobody else to say yes. */
    export let hostsHere = false;

    const ORDERS: VisitOrders[] = ["nobody", "walker"];

    let loading = true;
    let failed = false;
    let busy = false;
    let text = "";
    let homeInstructions = false;
    let orders: VisitOrders = "nobody";
    let drafting = false;
    let draft: string | undefined;
    let draftProblem: "limit" | "nothing" | "failed" | undefined;
    let dismissed = false;
    /** As it was read: what a yes already given was given to. */
    let kept = { text: "", homeInstructions: false, orders: "nobody" as VisitOrders };
    onDestroy(() => (dismissed = true));

    $: words = $LL.chat.brick.roomVisit;
    // Saving something the world's yes did not cover asks it again, so it is said before it is done
    $: asksAgain =
        brick.permit === "yes" &&
        !hostsHere &&
        ((text.trim() !== "" && text.trim() !== kept.text) ||
            (homeInstructions && !kept.homeInstructions) ||
            (orders === "walker" && kept.orders !== "walker"));

    async function load() {
        loading = true;
        failed = false;
        const setup = await readVisitSetup(brick.id, roomUrl);
        loading = false;
        if (!setup) {
            failed = true;
            return;
        }
        ({ text, homeInstructions, orders } = setup);
        kept = setup;
    }

    function ask() {
        if (drafting) return;
        drafting = true;
        draft = undefined;
        draftProblem = undefined;
        draftVisitText(brick.id, roomUrl)
            .then((answer) => {
                if ("text" in answer) draft = answer.text;
                else draftProblem = answer.problem;
            })
            .catch((error) => console.error(error))
            .finally(() => {
                drafting = false;
            });
    }

    function useDraft() {
        if (draft !== undefined) text = draft;
        draft = undefined;
    }

    /** Keeps what is written, then brings it (or asks). False when nothing could be kept, so the sheet stays. */
    async function keep(): Promise<boolean> {
        const saved = await saveVisitSetup(brick.id, roomUrl, { text, homeInstructions, orders });
        if (!saved) {
            warningMessageStore.addWarningMessage(words.saveFailed());
            return false;
        }
        if (saveOnly) {
            await loadRoomVisits();
            if (saved.asked) warningMessageStore.addWarningMessage(words.askedAgain({ place }));
            return true;
        }
        const outcome = await bringRoomBrick(brick.id, roomUrl);
        if (outcome.result === "not_yet") {
            warningMessageStore.addWarningMessage($LL.chat.brick.bringAlongNotYet({ name: brick.name }));
        } else if (outcome.result === "off") {
            warningMessageStore.addWarningMessage(words.isOff({ name: brick.name }));
        } else if (outcome.result === "wait") {
            warningMessageStore.addWarningMessage(words.wait({ place, time: askAgainTime(outcome.retryAt, language) }));
        } else if (outcome.result === "too_many") {
            warningMessageStore.addWarningMessage(words.tooMany());
        } else if (outcome.result === "asked") {
            // It had a yes: something here, or its name or look at home, is new since
            if (brick.permit === "yes") warningMessageStore.addWarningMessage(words.askedAgain({ place }));
        } else if (outcome.result !== "visiting") {
            // Someone else has it, or the place stopped taking visits: the row, read again, says which
            warningMessageStore.addWarningMessage(words.bringFailed({ name: brick.name }));
        }
        return true;
    }

    function submit() {
        if (busy || loading || failed) return;
        busy = true;
        keep()
            .then((done) => {
                if (done && !dismissed && isOpen) closeModal();
            })
            .catch((error) => console.error(error))
            .finally(() => {
                busy = false;
            });
    }

    onMount(() => {
        load().catch((error) => console.error(error));
    });
</script>

{#if isOpen}
    <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
    <div class="rvs-scrim" on:click|self={closeModal}>
        <form
            class="rvs u-surface"
            role="dialog"
            aria-modal="true"
            aria-labelledby="room-visit-title"
            data-testid="roomVisitSheet"
            use:keepFocusInside={closeModal}
            transition:fly={{ y: 16, duration: 200 }}
            on:submit|preventDefault={submit}
        >
            <button
                type="button"
                class="u-close absolute top-2 end-2"
                aria-label={$LL.chat.brick.closeCard()}
                on:click={closeModal}
            >
                <IconX font-size="20" />
            </button>
            <div class="rvs-head">
                <span class="rvs-pic"><BrickPicture look={brick.look ?? undefined} /></span>
                <span>
                    <h2 id="room-visit-title" class="u-display rvs-title">
                        {saveOnly
                            ? words.editTitle({ name: brick.name, place })
                            : words.bringTitle({ name: brick.name, place })}
                    </h2>
                    <span class="rvs-note">{words.from({ home: brick.home.universe })}</span>
                </span>
            </div>

            {#if loading}
                <p class="rvs-note">{$LL.chat.brick.loading()}</p>
            {:else if failed}
                <p class="rvs-note rvs-bad">{words.loadFailed()}</p>
                <button type="button" class="rvs-pill" on:click={load}>{$LL.chat.brick.tryAgain()}</button>
            {:else}
                <label class="rvs-l" for="room-visit-text">{words.knows({ name: brick.name, place })}</label>
                <p class="rvs-note">{words.knowsLine({ name: brick.name })}</p>
                <textarea
                    id="room-visit-text"
                    class="rvs-text"
                    rows="4"
                    dir="auto"
                    maxlength={VISIT_TEXT_MAX}
                    data-testid="roomVisitText"
                    bind:value={text}
                />
                <button type="button" class="rvs-pill" disabled={drafting} data-testid="roomVisitDraft" on:click={ask}
                    >{drafting ? words.drafting() : words.askToDraft()}</button
                >
                {#if draftProblem}
                    <p class="rvs-note rvs-bad" role="status">
                        {draftProblem === "nothing"
                            ? words.draftNothing({ name: brick.name })
                            : draftProblem === "limit"
                            ? words.draftLimit()
                            : words.draftFailed()}
                    </p>
                {/if}
                {#if draft !== undefined}
                    <div class="rvs-draft" data-testid="roomVisitDraftCard">
                        <b>{words.draftFrom({ name: brick.name })}</b>
                        <p dir="auto">{draft}</p>
                        <span class="rvs-note">{words.draftKept()}</span>
                        <span class="rvs-row">
                            <button type="button" class="rvs-pill" data-testid="roomVisitUseDraft" on:click={useDraft}
                                >{words.useThis()}</button
                            >
                            <button type="button" class="rvs-pill rvs-quiet" on:click={() => (draft = undefined)}
                                >{words.notNow()}</button
                            >
                        </span>
                    </div>
                {/if}

                <div class="rvs-set">
                    <label class="rvs-tx" for="room-visit-home">
                        <span class="rvs-l">{words.homeToo()}</span>
                        <span class="rvs-note">{homeInstructions ? words.homeOn() : words.homeOff()}</span>
                    </label>
                    <PageSwitch
                        id="room-visit-home"
                        checked={homeInstructions}
                        label={words.homeToo()}
                        testId="roomVisitHome"
                        onChange={(on) => (homeInstructions = on)}
                    />
                </div>

                <div class="rvs-l" id="room-visit-orders">{words.orders()}</div>
                <div class="rvs-seg" role="radiogroup" aria-labelledby="room-visit-orders">
                    {#each ORDERS as choice (choice)}
                        <button
                            type="button"
                            role="radio"
                            aria-checked={orders === choice}
                            data-testid={`roomVisitOrders-${choice}`}
                            on:click={() => (orders = choice)}
                            >{choice === "nobody" ? words.nobody() : words.walker()}</button
                        >
                    {/each}
                </div>

                <p class="rvs-note">{words.usage()}</p>
                {#if !saveOnly}
                    <p class="rvs-note">{words.ownGoes({ name: brick.name })}</p>
                {/if}
                {#if asksAgain}
                    <p class="rvs-first" data-testid="roomVisitAsksAgain">
                        <IconInfoCircle font-size="18" />{words.asksAgain({ place, name: brick.name })}
                    </p>
                {/if}
                {#if !saveOnly && !hostsHere && brick.permit !== "yes"}
                    <p class="rvs-first"><IconInfoCircle font-size="18" />{words.yesFirst({ place })}</p>
                {/if}
            {/if}

            <div class="rvs-foot">
                <button type="button" class="rvs-pill" on:click={closeModal}>{words.cancel()}</button>
                <button
                    type="submit"
                    class="rvs-pill rvs-go"
                    disabled={busy || loading || failed}
                    data-testid="roomVisitSubmit">{saveOnly ? words.save() : words.bring()}</button
                >
            </div>
        </form>
    </div>
{/if}

<style>
    .rvs-scrim {
        position: fixed;
        inset: 0;
        z-index: 2001;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 12px;
        background: rgba(10, 8, 20, 0.45);
        pointer-events: auto;
    }
    .rvs {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 10px;
        width: 100%;
        max-width: 400px;
        max-height: 100%;
        overflow-y: auto;
        box-sizing: border-box;
        margin: 0;
        padding: 16px;
        border-radius: 16px;
        color: #fff;
        text-align: start;
    }
    .rvs button,
    .rvs textarea {
        font-family: inherit;
    }
    .rvs p {
        margin: 0;
    }
    .rvs-head {
        display: flex;
        align-items: center;
        gap: 12px;
        padding-inline-end: 44px;
    }
    .rvs-pic {
        display: grid;
        place-items: center;
        flex: none;
        width: 44px;
        height: 44px;
    }
    .rvs-title {
        margin: 0;
        font-size: 18px;
        line-height: 24px;
    }
    .rvs-l {
        font-size: 13px;
        font-weight: 600;
    }
    .rvs-note {
        font-size: 12.5px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.64);
    }
    .rvs-bad {
        color: #ff8a7a;
    }
    .rvs-text {
        width: 100%;
        box-sizing: border-box;
        flex: none;
        margin: 0;
        padding: 10px 12px;
        border: 0;
        border-radius: 12px;
        background: rgba(0, 0, 0, 0.25);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.18);
        font-size: 16px;
        line-height: 1.4;
        color: #fff;
        resize: vertical;
        outline: none;
    }
    .rvs-text:focus-visible {
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.6);
    }
    .rvs-draft {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 12px;
        border-radius: 14px;
        background: rgba(134, 41, 252, 0.1);
        border: 1px solid rgba(167, 139, 250, 0.35);
        font-size: 14px;
    }
    .rvs-draft p {
        white-space: pre-wrap;
        line-height: 1.45;
    }
    .rvs-row {
        display: flex;
        gap: 8px;
    }
    .rvs-pill {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        align-self: flex-start;
        flex: none;
        height: 44px;
        margin: 0;
        padding: 0 18px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        font-size: 14px;
        font-weight: 600;
        color: #fff;
        cursor: pointer;
    }
    .rvs-quiet {
        background: transparent;
    }
    .rvs-go {
        background: linear-gradient(90deg, #8629fc, #4156f6);
    }
    .rvs-pill:disabled {
        opacity: 0.5;
        cursor: default;
    }
    .rvs-pill:focus-visible,
    .rvs-seg button:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .rvs-set {
        display: flex;
        align-items: center;
        gap: 12px;
    }
    .rvs-tx {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
        cursor: pointer;
    }
    .rvs-seg {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 4px;
        padding: 3px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
    }
    .rvs-seg button {
        min-height: 40px;
        margin: 0;
        padding: 4px 10px;
        border: 1px solid transparent;
        border-radius: 999px;
        background: transparent;
        font-size: 13px;
        font-weight: 600;
        color: rgba(244, 242, 250, 0.7);
        cursor: pointer;
    }
    .rvs-seg button[aria-checked="true"] {
        border-color: rgba(167, 139, 250, 0.6);
        background: rgba(134, 41, 252, 0.2);
        color: #fff;
    }
    .rvs-first {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 13px;
        font-weight: 600;
    }
    .rvs-foot {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        padding-top: 4px;
    }
</style>
