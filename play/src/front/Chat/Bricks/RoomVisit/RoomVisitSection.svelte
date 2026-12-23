<script lang="ts">
    import { openModal } from "svelte-modals";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import BrickPicture from "../BrickPicture.svelte";
    import { awayGroups, rowState, type HostedBrick, type RoomBrickRow, type RowState } from "./RoomVisit";
    import { answerRoomVisit, cancelRoomVisitAsk, endRoomVisit, roomVisitsStore } from "./RoomVisitStore";
    import RoomVisitSheet from "./RoomVisitSheet.svelte";

    /**
     * Room Bricks on the Bricks page. `host`: for someone who manages Bricks in this world, who asks to visit, who is
     * visiting and who else may, with yes, no, Send home and taking a yes back. `mine`: the room Bricks this person
     * manages elsewhere, grouped by the universe they live in, with Bring, End visit, Cancel ask and where each stands.
     */
    export let part: "host" | "mine";

    let busy = new Set<string>();

    $: words = $LL.chat.brick.roomVisit;
    $: visits = $roomVisitsStore;
    $: groups = awayGroups(visits);
    $: place = visits?.place?.name ?? "";

    /** One thing at a time for a Brick. `work` resolves with what to say when it did not go through. */
    async function once(id: string, work: () => Promise<string | undefined>) {
        if (busy.has(id)) return;
        busy = new Set([...busy, id]);
        const said = await work();
        busy = new Set([...busy].filter((one) => one !== id));
        if (said) warningMessageStore.addWarningMessage(said);
    }

    function answer(brick: HostedBrick, yes: boolean) {
        const roomUrl = visits?.roomUrl;
        if (!roomUrl) return;
        once(brick.id, async () => {
            const done = await answerRoomVisit(brick.id, roomUrl, yes, brick.version);
            if (done === "changed") return words.changed();
            return done === "failed" ? words.answerFailed() : undefined;
        }).catch((error) => console.error(error));
    }

    function end(brick: RoomBrickRow) {
        once(brick.id, async () =>
            (await endRoomVisit(brick.id)) ? undefined : $LL.chat.brick.endVisitFailed()
        ).catch((error) => console.error(error));
    }

    function cancel(brick: RoomBrickRow) {
        const roomUrl = visits?.roomUrl;
        if (!roomUrl) return;
        once(brick.id, async () =>
            (await cancelRoomVisitAsk(brick.id, roomUrl)) ? undefined : words.cancelFailed()
        ).catch((error) => console.error(error));
    }

    /** The words and settings of its visit here; with no visit under way, "Bring" is at the foot of them. */
    function open(brick: RoomBrickRow, state: RowState) {
        if (!visits || state === "out" || state === "closed" || (state === "away" && !canBring(brick))) return;
        openModal(RoomVisitSheet, {
            brick,
            place,
            roomUrl: visits.roomUrl,
            saveOnly: state === "asked" || state === "end",
            hostsHere: !!visits.hosting,
            language: $locale,
        });
    }

    /** It walks with the person but not here, and this place could take it. */
    function canBring(brick: RoomBrickRow): boolean {
        return !brick.atHome && !!visits?.place?.takesVisits;
    }

    function line(brick: RoomBrickRow, state: RowState): string {
        if (state === "asked") return words.asked({ place });
        if (state === "no") return words.saidNo();
        if (state === "home") return words.sentHome();
        if (state === "end") return words.walkingWithYou({ place: brick.visit?.place ?? place });
        if (state === "away") return words.notHere();
        if (state === "out") return words.outWith({ by: brick.visit?.by ?? "" });
        if (state === "closed") return words.closed({ place });
        return words.livesIn({ room: brick.home.room });
    }
</script>

{#if part === "host" && visits?.hosting}
    {#if visits.hosting.asks.length > 0}
        <div class="rv-sec">{words.asksTitle()} · {visits.hosting.asks.length}</div>
        {#each visits.hosting.asks as brick (brick.id)}
            <div class="rv-card" data-testid="roomVisitAsk">
                <div class="rv-head">
                    <span class="rv-pic"><BrickPicture look={brick.look ?? undefined} /></span>
                    <span class="rv-tx">
                        <span class="rv-t">{brick.name}</span>
                        <span class="rv-m">{words.from({ home: brick.from })}</span>
                        <span class="rv-m">{words.askedBy({ by: brick.by, name: brick.name })}</span>
                    </span>
                </div>
                <span class="rv-k">{words.told()}</span>
                <p class="rv-said" dir="auto">{brick.text || words.toldNothing()}</p>
                <span class="rv-k">{words.brings()}</span>
                <p>{brick.settings.homeInstructions ? words.bringsHome() : words.bringsNothing()}</p>
                <span class="rv-k">{words.orders()}</span>
                <p>{brick.settings.orders === "walker" ? words.walker() : words.nobody()}</p>
                <span class="rv-m">{words.usage()}</span>
                <div class="rv-answers">
                    <PageButton
                        tall
                        disabled={busy.has(brick.id)}
                        testId="roomVisitNo"
                        on:click={() => answer(brick, false)}>{words.no()}</PageButton
                    >
                    <PageButton
                        tall
                        go
                        disabled={busy.has(brick.id)}
                        testId="roomVisitYes"
                        on:click={() => answer(brick, true)}>{words.yes()}</PageButton
                    >
                </div>
                <span class="rv-m">{words.sendAnyTime()}</span>
            </div>
        {/each}
    {/if}
    {#if visits.hosting.visitors.length > 0}
        <div class="rv-sec">{words.visitingTitle()} · {visits.hosting.visitors.length}</div>
        {#each visits.hosting.visitors as brick (brick.id)}
            <div class="rv-card" data-testid="roomVisitor">
                <div class="rv-head">
                    <span class="rv-pic"><BrickPicture look={brick.look ?? undefined} /></span>
                    <span class="rv-tx">
                        <span class="rv-t">{brick.name}</span>
                        <span class="rv-m">{words.fromWith({ home: brick.from, name: brick.by })}</span>
                    </span>
                    <PageButton
                        tall
                        disabled={busy.has(brick.id)}
                        testId="roomVisitSendHome"
                        on:click={() => answer(brick, false)}>{words.sendHome()}</PageButton
                    >
                </div>
                <span class="rv-k">{words.told()}</span>
                <p class="rv-said" dir="auto">{brick.text || words.toldNothing()}</p>
                <span class="rv-m">{brick.settings.homeInstructions ? words.bringsHome() : words.bringsNothing()}</span>
                <span class="rv-m"
                    >{words.orders()}: {brick.settings.orders === "walker" ? words.walker() : words.nobody()}</span
                >
            </div>
        {/each}
    {/if}
    {#if visits.hosting.allowed.length > 0}
        <div class="rv-sec">{words.canVisitTitle()} · {visits.hosting.allowed.length}</div>
        {#each visits.hosting.allowed as brick (brick.id)}
            <div class="rv-row" data-testid="roomVisitAllowed">
                <span class="rv-pic"><BrickPicture look={brick.look ?? undefined} /></span>
                <span class="rv-tx">
                    <span class="rv-t">{brick.name}</span>
                    <span class="rv-m">{words.from({ home: brick.from })}</span>
                </span>
                <PageButton
                    tall
                    disabled={busy.has(brick.id)}
                    testId="roomVisitWithdraw"
                    on:click={() => answer(brick, false)}>{words.withdraw()}</PageButton
                >
            </div>
        {/each}
    {/if}
{:else if part === "mine"}
    {#each groups as group (group.universe)}
        <div class="rv-sec">{group.universe} · {group.bricks.length}</div>
        {#each group.bricks as brick (brick.id)}
            {@const state = rowState(brick, visits?.place ?? null)}
            <div class="rv-row" data-testid="roomVisitRow">
                <button
                    type="button"
                    class="rv-open"
                    disabled={state === "out" || state === "closed" || (state === "away" && !canBring(brick))}
                    on:click={() => open(brick, state)}
                >
                    <span class="rv-pic"><BrickPicture look={brick.look ?? undefined} /></span>
                    <span class="rv-tx">
                        <span class="rv-t">{brick.name}</span>
                        <span class="rv-m">{line(brick, state)}</span>
                    </span>
                </button>
                {#if state === "bring" || state === "no" || state === "home" || (state === "away" && canBring(brick))}
                    <PageButton tall testId="roomVisitBring" on:click={() => open(brick, state)}
                        >{state === "no" || state === "home" ? words.askAgain() : words.bring()}</PageButton
                    >
                {/if}
                {#if state === "asked"}
                    <PageButton
                        tall
                        disabled={busy.has(brick.id)}
                        testId="roomVisitCancelAsk"
                        on:click={() => cancel(brick)}>{words.cancelAsk()}</PageButton
                    >
                {:else if state === "end" || state === "away"}
                    <PageButton tall disabled={busy.has(brick.id)} testId="roomVisitEnd" on:click={() => end(brick)}
                        >{$LL.chat.brick.endVisit()}</PageButton
                    >
                {/if}
            </div>
        {/each}
    {/each}
{/if}

<style>
    .rv-sec {
        display: flex;
        align-items: center;
        min-height: 44px;
        margin: 4px 0 0;
        padding: 0 8px;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: rgba(244, 242, 250, 0.5);
    }
    /* Spacing between letters breaks the joins of Arabic words */
    :global([dir="rtl"]) .rv-sec {
        letter-spacing: 0;
    }
    .rv-row,
    .rv-head {
        display: flex;
        align-items: center;
        gap: 10px;
    }
    .rv-row {
        flex: none;
        min-height: 56px;
        padding: 6px 8px;
    }
    .rv-open {
        display: flex;
        align-items: center;
        gap: 10px;
        flex: 1;
        min-width: 0;
        margin: 0;
        padding: 0;
        border: 0;
        border-radius: 14px;
        background: transparent;
        font: inherit;
        text-align: start;
        color: #fff;
        cursor: pointer;
    }
    .rv-open:disabled {
        cursor: default;
    }
    .rv-open:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .rv-pic {
        display: grid;
        place-items: center;
        flex: none;
        width: 44px;
        height: 44px;
        border-radius: 50%;
        background: rgba(134, 41, 252, 0.16);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.28);
    }
    .rv-tx {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
    }
    .rv-t {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 14px;
        font-weight: 600;
    }
    .rv-m {
        font-size: 12.5px;
        line-height: 1.3;
        color: rgba(244, 242, 250, 0.64);
    }
    .rv-card {
        display: flex;
        flex-direction: column;
        flex: none;
        gap: 6px;
        padding: 14px;
        border-radius: 16px;
        background: rgba(134, 41, 252, 0.1);
        border: 1px solid rgba(167, 139, 250, 0.35);
        font-size: 14px;
        line-height: 1.45;
    }
    .rv-card p {
        margin: 0;
    }
    .rv-k {
        margin-top: 4px;
        font-size: 12px;
        font-weight: 700;
        color: rgba(244, 242, 250, 0.64);
    }
    .rv-said {
        max-height: 140px;
        overflow-y: auto;
        white-space: pre-wrap;
        padding-inline-start: 10px;
        border-inline-start: 2px solid rgba(167, 139, 250, 0.5);
    }
    .rv-answers {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
        padding-top: 4px;
    }
</style>
