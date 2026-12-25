<script lang="ts">
    import { onDestroy, onMount, tick } from "svelte";
    import { get } from "svelte/store";
    import { locale } from "../../../i18n/i18n-svelte";
    import { firstChatWords } from "../../../i18n/brickFirstChat";
    import { NAME_MAX } from "../../external-modules/bots/roomBricksModel";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import { changeMyBrick, myBricksStore } from "./MyBricksStore";
    import type { BrickCard } from "./Brick";
    import {
        asksForName,
        cleanFirstName,
        firstApps,
        hasComputer,
        keepShownApps,
        rememberShownApps,
        type FirstApp,
    } from "./BrickFirstChat";
    import { brickComputers } from "./Computer/BrickComputerStore";
    import { connectFromCard } from "./Apps/ChatConnect";
    import { connectApp } from "./Apps/ConnectApp";
    import { signInInPopup } from "./Apps/Reconnect";
    import { loadMyApps } from "./Apps/AppsStore";
    import { openAppsPage } from "./Apps/OpenApps";
    import { IconApps, IconCalendarEvent, IconCheck, IconDeviceDesktop, IconMail, IconPlug, IconX } from "@wa-icons";

    export let brick: BrickCard;
    $: words = firstChatWords($locale);
    $: computer = hasComputer($brickComputers.get(brick.id));
    let active = true;
    onDestroy(() => (active = false));
    const current = () => active && get(myBricksStore)?.find((card) => card.id === brick.id && card.enabled);
    let typing = false;
    let field: HTMLInputElement;
    let name = "";
    let saving = false;
    let failed = false;
    let saved: string | undefined;
    const renameLocked = () => saving || saved !== undefined;
    async function typeName() {
        typing = true;
        await tick();
        field?.focus();
    }
    async function rename(input: string) {
        const next = cleanFirstName(input);
        const ownerBrick = current();
        if (!next || renameLocked() || !ownerBrick || !asksForName(ownerBrick)) return;
        saving = true;
        failed = false;
        try {
            if (await changeMyBrick(brick.id, { name: next })) {
                const fresh = current();
                if (fresh && fresh.name === next) saved = fresh.name;
            }
        } finally {
            saving = false;
            failed = !saved;
        }
    }

    let offers = firstApps(null);
    let connecting: string | undefined;
    let problem: "stopped" | "blocked" | "unchecked" | "notLet" | undefined;
    async function readOffers() {
        const answer = await botApiService.getBrickAppOffers(brick.id).catch(() => undefined);
        if (current()) offers = firstApps(answer);
    }
    onMount(() => {
        void readOffers();
    });
    // What is shown is remembered, to be kept as suggested once the person answers: by tapping one (below), or by writing
    let answered = false;
    const keepShown = () => {
        answered = true;
        void keepShownApps(brickId);
    };
    $: brickId = brick.id;
    $: if (!answered)
        rememberShownApps(
            brickId,
            offers.rows.map((row) => row.offer.app)
        );

    async function start({ offer }: FirstApp) {
        if (connecting || !current()) return;
        keepShown();
        connecting = offer.app;
        problem = undefined;
        try {
            // Same sign-in and grant as offer_app, invoked synchronously from the tap. No prior task to resume.
            const result = await connectFromCard(offer, brick.id, {
                connectListedApp: (key) => botApiService.connectListedApp(key),
                signIn: (makeApp, alreadyConnected) => signInInPopup(makeApp, { alreadyConnected }),
                connectReadyMade: ({ key, name }) =>
                    connectApp({ kind: "readyMade", key, name, blurb: "", connectionId: null }),
                isConnected: async (id) => {
                    const answer = (await botApiService.getMyApp(id)) as { app?: { connected?: unknown } } | undefined;
                    return answer?.app?.connected === true;
                },
                letBrickUse: (appId, id) => botApiService.letBrickUseApp(appId, id),
                refresh: () => loadMyApps(true),
                carryOn: () => Promise.resolve(),
            });
            if (!current()) return;
            if (result === "connected") {
                offers = { rows: offers.rows.filter((row) => row.offer.app !== offer.app), hasApps: true };
            } else problem = result === "not_let" || result === "not_resumed" ? "notLet" : result;
        } catch {
            problem = "unchecked";
        } finally {
            if (connecting === offer.app) connecting = undefined;
        }
    }
</script>

<div class="first" data-testid="brickFirstChat">
    {#if computer || offers.hasApps}
        <ul class="abilities">
            {#if computer}
                <li><IconDeviceDesktop aria-hidden="true" /><span>{words.computer}</span></li>
            {/if}
            {#if offers.hasApps}
                <li><IconApps aria-hidden="true" /><span>{words.apps}</span></li>
            {/if}
        </ul>
    {/if}
    {#if saved}
        <p role="status" class="confirmed" dir="auto">{words.saved(saved)}</p>
    {:else if asksForName(brick)}
        <section class="naming">
            <p><b>{words.ask}</b> <span>{words.later}</span></p>
            {#if typing}
                <form on:submit|preventDefault={() => rename(name)}>
                    <input
                        bind:this={field}
                        bind:value={name}
                        maxlength={NAME_MAX}
                        disabled={saving}
                        placeholder={words.type}
                        aria-label={words.type}
                        autocomplete="off"
                    />
                    <button type="submit" aria-label={words.save} disabled={saving || !cleanFirstName(name)}>
                        <IconCheck aria-hidden="true" />
                    </button>
                    <button type="button" aria-label={words.cancel} disabled={saving} on:click={() => (typing = false)}>
                        <IconX aria-hidden="true" />
                    </button>
                </form>
            {:else}
                <div class="chips">
                    {#each words.names as suggestion (suggestion)}
                        <button type="button" disabled={saving} on:click={() => rename(suggestion)}>{suggestion}</button
                        >
                    {/each}
                    <button type="button" class="custom" disabled={saving} on:click={typeName}>{words.type}</button>
                </div>
            {/if}
            {#if failed}<p role="alert">{words.failed}</p>{/if}
        </section>
    {/if}

    <div class="apps">
        {#each offers.rows as row (row.offer.app)}
            <button
                type="button"
                class="app"
                data-testid="firstApp"
                disabled={!!connecting}
                aria-busy={connecting === row.offer.app}
                on:click={() => start(row)}
            >
                <span class="icon {row.kind}" aria-hidden="true">
                    <svelte:component
                        this={row.kind === "calendar" ? IconCalendarEvent : row.kind === "email" ? IconMail : IconPlug}
                    />
                </span>
                <span class="description"><b dir="auto">{row.offer.name}</b><span>{words[row.kind]}</span></span>
                <span class="action">{row.offer.state === "connected" ? words.allow : words.connect}</span>
            </button>
        {/each}
        <button
            class="more"
            type="button"
            on:click={() => {
                keepShown();
                openAppsPage();
            }}>{words.more}</button
        >
    </div>
    {#if problem}<p role="alert">{words[problem]}</p>{/if}
</div>

<style>
    .first {
        display: grid;
        gap: 12px;
        margin: 6px 16px 0;
        max-width: 34rem;
        min-width: 0;
        font-size: 14px;
        line-height: 1.35;
        color: #fff;
        overflow-wrap: anywhere;
    }
    .first p,
    .abilities {
        margin: 0;
        padding: 0;
    }
    .abilities {
        list-style: none;
        display: grid;
        gap: 6px;
    }
    .abilities li {
        display: flex;
        align-items: flex-start;
        gap: 8px;
    }
    .first :global(svg) {
        flex: none;
        font-size: 18px;
    }
    .abilities :global(svg) {
        color: #c4b5fd;
    }
    .naming p span,
    .description span {
        color: #d2cfdf;
        font-size: 13px;
    }
    .confirmed {
        color: #b2f5d0;
    }
    .first button {
        margin: 0;
        border: 0;
        font: inherit;
        cursor: pointer;
        background: transparent;
        color: inherit;
    }
    .first button:focus-visible,
    .first input:focus-visible {
        outline: 2px solid #dacfff;
        outline-offset: -2px;
    }
    .first button:disabled {
        opacity: 0.6;
        cursor: default;
    }
    form,
    .chips {
        display: flex;
        gap: 6px;
        margin-top: 8px;
    }
    .chips {
        flex-wrap: wrap;
    }
    input {
        min-width: 0;
        flex: 1;
        padding: 6px 10px;
        background: #171426;
        color: #fff;
        border: 1px solid #6d658d;
        border-radius: 10px;
    }
    form button,
    .chips button {
        display: grid;
        place-items: center;
        min-height: 34px;
        background: #3a3054;
        border: 1px solid #5e507b;
        border-radius: 20px;
        font-size: 13px;
        font-weight: 600;
        padding: 5px 10px;
    }
    .chips .custom {
        background: transparent;
        color: #d9ccff;
    }
    .apps {
        display: grid;
        background: rgb(20 17 35 / 0.58);
        border: 1px solid rgb(255 255 255 / 0.16);
        border-radius: 14px;
    }
    .app {
        display: flex;
        align-items: center;
        gap: 10px;
        text-align: start;
        min-width: 0;
        padding: 10px;
    }
    .first .app {
        border-bottom: 1px solid rgb(255 255 255 / 0.12);
    }
    .description {
        display: grid;
        flex: 1;
        min-width: 0;
    }
    .action {
        color: #d5c4ff;
        font-size: 13px;
        font-weight: 600;
        max-width: 32%;
    }
    .icon {
        flex: none;
        display: grid;
        place-items: center;
        width: 32px;
        height: 32px;
        border-radius: 10px;
        background: #383151;
        color: #cec1ff;
    }
    .email {
        background: #153952;
        color: #a6dcff;
    }
    .calendar {
        background: #42314b;
        color: #ffd1f2;
    }
    .first .more {
        color: #d5c4ff;
        font-weight: 600;
        padding: 9px;
    }
    .first button:enabled:hover {
        background: rgb(255 255 255 / 0.1);
    }
    .first [role="alert"] {
        color: #fecaca;
        font-size: 13px;
    }
</style>
