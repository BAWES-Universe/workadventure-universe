<script lang="ts">
    import { createEventDispatcher, onMount } from "svelte";
    import { get } from "svelte/store";
    import LL from "../../../i18n/i18n-svelte";
    import { wokaMenuStore } from "../../Stores/WokaMenuStore";
    import { userIsConnected } from "../../Stores/MenuStore";
    import { chatSheetLayoutStore } from "../../Chat/ChatSheetStore";
    import { openBrickChat } from "../../Chat/Bricks/BrickChat";
    import { endBrickVisit } from "../../Chat/Bricks/BrickVisitStore";
    import { loadMyBricks, myBricksStore } from "../../Chat/Bricks/MyBricksStore";
    import { composerStarterStore } from "../../Chat/Stores/ComposerStarterStore";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import BrickFace from "../Guide/BrickFace.svelte";
    import type { CardAction } from "./personCardModel";
    import { IconChevronRight, IconDoorExit, IconHome, IconMessageCircle, IconWalk, IconX } from "@wa-icons";

    /**
     * The card of a Brick that walks beside someone: its owner talks to it, asks to be taken somewhere or sends it home;
     * a host of the room can ask it to leave; anyone can talk to it. Other actions it has stay, as plain rows.
     */
    export let name: string;
    export let botId: string;
    export let userId: number;
    /** Whose Brick it is. */
    export let owner: string;
    /** Resting, not ready: said under its name, as it is worth knowing. */
    export let state: string | undefined = undefined;
    /** The card's other answers (may this person message it) aren't in yet. */
    export let loading = false;
    export let actions: CardAction[] = [];

    const dispatch = createEventDispatcher<{ select: string; close: void }>();

    /** Undefined until known, so no row appears late and moves the others. */
    let mine: boolean | undefined;
    let host = false;
    let busy: "home" | "leave" | undefined;
    let failed: "home" | "leave" | undefined;

    onMount(() => {
        (async () => {
            if (get(userIsConnected) && !get(myBricksStore)) await loadMyBricks();
            const own = get(myBricksStore)?.some((brick) => brick.id === botId) === true;
            if (!own && get(userIsConnected)) host = await botApiService.hostsThisRoom();
            mine = own;
        })().catch((error) => {
            console.warn("Could not tell whose Brick this is", error);
            mine = false;
        });
    });

    $: ready = !loading && mine !== undefined;
    // "Chat with" is the card's Message button; on your own Brick it opens its own chat, which is always there.
    $: message = actions.find((action) => action.testId === "wokamenu-message-button");
    $: others = actions.filter((action) => action !== message);
    $: subtitle = mine
        ? $LL.chat.brick.yourVisiting()
        : host
        ? $LL.chat.brick.ownersVisitingYours({ name: owner })
        : $LL.chat.brick.ownersVisiting({ name: owner });

    function chat() {
        if (mine) {
            wokaMenuStore.clear();
            openBrickChat(botId).catch((error) => console.error(error));
        } else if (message) {
            dispatch("select", message.id);
        }
    }

    async function takeMeSomewhere() {
        const words = $LL.chat.brick.takeMeStart();
        wokaMenuStore.clear();
        const room = await openBrickChat(botId);
        if (room) composerStarterStore.set({ roomId: room.id, words });
    }

    async function sendHome() {
        busy = "home";
        failed = undefined;
        if (await endBrickVisit(botId)) {
            wokaMenuStore.removeRemotePlayer(`bot-${botId}`);
        } else {
            failed = "home";
        }
        busy = undefined;
    }

    async function askToLeave() {
        busy = "leave";
        failed = undefined;
        try {
            const answer = await botApiService.askBrickToLeave(botId);
            // Already gone ("not_visiting") is what was asked for
            if (answer.left || answer.reason === "not_visiting") {
                wokaMenuStore.removeRemotePlayer(`bot-${botId}`);
            } else {
                failed = "leave";
            }
        } catch (error) {
            console.warn("Could not ask a Brick to leave", error);
            failed = "leave";
        }
        busy = undefined;
    }

    function close() {
        dispatch("close");
    }
</script>

<!-- A phone held upright gets it as a sheet over the dimmed map. -->
{#if $chatSheetLayoutStore}
    <button type="button" class="brick-scrim" tabindex="-1" aria-label={$LL.actionbar.close()} on:click={close} />
{/if}
<div class="brick-card u-surface" class:sheet={$chatSheetLayoutStore} data-testid="actions-menu">
    {#if $chatSheetLayoutStore}
        <span class="grab" aria-hidden="true" />
    {/if}
    <header class="who">
        <BrickFace {userId} {name} size={64} />
        <div class="names">
            <h3 class="name">{name}</h3>
            {#if mine !== undefined}
                <p class="sub">{subtitle}{state ? ` · ${state}` : ""}</p>
            {/if}
        </div>
        <button type="button" class="u-close x" aria-label={$LL.actionbar.close()} on:click={close}
            ><IconX font-size="20" /></button
        >
    </header>

    {#if ready}
        <div class="rows">
            {#if mine || message}
                <button type="button" class="u-menu-row row" data-testid="brickCardChat" on:click={chat}>
                    <span class="disc"><IconMessageCircle font-size="20" /></span>
                    <span class="words">
                        <b>{$LL.chat.brick.chatWith({ name })}</b>
                        <!-- Who pays for the talk. Its owner knows. -->
                        {#if !mine}<span>{$LL.chat.brick.chatWithLine()}</span>{/if}
                    </span>
                    <IconChevronRight class="go rtl:-scale-x-100" font-size="18" aria-hidden="true" />
                </button>
            {/if}
            {#if mine}
                <button
                    type="button"
                    class="u-menu-row row"
                    data-testid="brickCardTakeMe"
                    on:click={() => takeMeSomewhere().catch((error) => console.error(error))}
                >
                    <span class="disc"><IconWalk font-size="20" /></span>
                    <span class="words"
                        ><b>{$LL.chat.brick.takeMe()}</b><span>{$LL.chat.brick.takeMeLine({ name })}</span></span
                    >
                    <IconChevronRight class="go rtl:-scale-x-100" font-size="18" aria-hidden="true" />
                </button>
                <button
                    type="button"
                    class="u-menu-row row"
                    data-testid="brickCardSendHome"
                    disabled={busy !== undefined}
                    aria-busy={busy === "home"}
                    on:click={sendHome}
                >
                    <span class="disc"><IconHome font-size="20" /></span>
                    <span class="words">
                        <b>{$LL.chat.brick.sendHome()}</b>
                        {#if failed === "home"}
                            <span class="failed" role="alert">{$LL.chat.brick.sendHomeFailed({ name })}</span>
                        {:else}
                            <span
                                >{busy === "home"
                                    ? $LL.chat.brick.sendingHome()
                                    : $LL.chat.brick.sendHomeLine({ name })}</span
                            >
                        {/if}
                    </span>
                    <IconChevronRight class="go rtl:-scale-x-100" font-size="18" aria-hidden="true" />
                </button>
            {:else if host}
                <button
                    type="button"
                    class="u-menu-row row"
                    data-testid="brickCardAskToLeave"
                    disabled={busy !== undefined}
                    aria-busy={busy === "leave"}
                    on:click={askToLeave}
                >
                    <span class="disc orange"><IconDoorExit font-size="20" /></span>
                    <span class="words">
                        <b>{$LL.chat.brick.askLeave({ name })}</b>
                        {#if failed === "leave"}
                            <span class="failed" role="alert">{$LL.chat.brick.askLeaveFailed({ name })}</span>
                        {:else}
                            <span
                                >{busy === "leave"
                                    ? $LL.chat.brick.askingLeave({ name })
                                    : $LL.chat.brick.askLeaveLine({ name, owner })}</span
                            >
                        {/if}
                    </span>
                    <IconChevronRight class="go rtl:-scale-x-100" font-size="18" aria-hidden="true" />
                </button>
            {/if}
            {#each others as action (action.id)}
                <button
                    type="button"
                    class="u-menu-row row"
                    data-testid={action.testId}
                    on:click={() => dispatch("select", action.id)}
                >
                    <span class="disc"
                        >{#if action.icon}<svelte:component this={action.icon} />{:else if action.iconSrc}<img
                                src={action.iconSrc}
                                alt=""
                            />{/if}</span
                    >
                    <span class="words"><b>{action.label}</b></span>
                    <IconChevronRight class="go rtl:-scale-x-100" font-size="18" aria-hidden="true" />
                </button>
            {/each}
        </div>
        {#if mine}
            <p class="hint">{$LL.chat.brick.tellIt({ name })}</p>
        {/if}
    {:else}
        <div class="rows" aria-hidden="true"><i class="wait" /><i class="wait" /></div>
    {/if}
</div>

<style>
    .brick-scrim {
        position: fixed;
        inset: 0;
        z-index: 1000;
        margin: 0;
        padding: 0;
        border: 0;
        border-radius: 0;
        background: rgba(9, 7, 16, 0.55);
        pointer-events: auto;
    }
    .brick-card {
        width: 384px;
        max-width: 100%;
        max-height: calc(100dvh - 100px);
        overflow-y: auto;
        border-radius: 20px;
        padding: 14px 18px 18px;
        color: #fff;
        pointer-events: auto;
        text-align: start;
    }
    .brick-card.sheet {
        position: fixed;
        inset-inline: 0;
        bottom: 0;
        z-index: 1001;
        width: 100%;
        max-height: calc(100dvh - 120px);
        border-radius: 26px 26px 0 0;
        padding-top: 0;
        padding-bottom: calc(22px + env(safe-area-inset-bottom, 0px));
    }
    .grab {
        display: block;
        width: 40px;
        height: 5px;
        margin: 9px auto 14px;
        border-radius: 9px;
        background: rgba(255, 255, 255, 0.28);
    }
    .who {
        display: flex;
        align-items: center;
        gap: 14px;
        margin-bottom: 10px;
    }
    .names {
        min-width: 0;
        flex: 1;
    }
    .name {
        margin: 0;
        font-size: 21px;
        font-weight: 700;
        line-height: 1.25;
        text-transform: none;
        letter-spacing: 0;
        overflow-wrap: anywhere;
    }
    .sub {
        margin: 0;
        font-size: 13.5px;
        line-height: 1.38;
        color: rgba(255, 255, 255, 0.62);
    }
    .x {
        flex: none;
        width: 44px;
        height: 44px;
        border-radius: 50%;
        background: rgba(255, 255, 255, 0.08);
    }
    .rows {
        display: flex;
        flex-direction: column;
    }
    .row {
        gap: 13px;
        min-height: 62px;
        margin: 0;
        padding: 9px 4px;
        border-width: 0;
        border-radius: 0;
        text-align: start;
    }
    .row + .row {
        border-top: 1px solid rgba(255, 255, 255, 0.07);
    }
    .disc {
        flex: none;
        display: grid;
        place-items: center;
        width: 40px;
        height: 40px;
        border-radius: 50%;
        background: rgba(255, 255, 255, 0.08);
    }
    .disc.orange {
        background: rgba(251, 146, 60, 0.16);
        color: #fdba74;
    }
    .disc :global(svg),
    .disc img {
        width: 20px;
        height: 20px;
    }
    .words {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-width: 0;
        overflow-wrap: anywhere;
    }
    .words b {
        font-size: 15.5px;
        line-height: 1.25;
    }
    .words span {
        font-size: 13.5px;
        font-weight: 400;
        line-height: 1.38;
        color: rgba(255, 255, 255, 0.62);
    }
    .words .failed {
        color: #fca5a5;
    }
    .row :global(.go) {
        flex: none;
        color: rgba(255, 255, 255, 0.45);
    }
    .hint {
        margin: 14px 0 0;
        font-size: 13.5px;
        color: rgba(255, 255, 255, 0.62);
    }
    .wait {
        height: 44px;
        margin: 9px 0;
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.06);
    }
</style>
