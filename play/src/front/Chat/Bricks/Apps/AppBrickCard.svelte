<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import AppRows from "../../../external-modules/bots/components/AppRows.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import {
        beginBot,
        botToolsStore,
        loadServerTools,
        setServers,
    } from "../../../external-modules/bots/stores/BotToolsStore";
    import type { Row } from "../../../external-modules/bots/toolsModel";

    /**
     * What one Brick may do with the App, in the App page's five rows. The same choice the Brick's own screen and its page make
     * (the bot tools store), so a change here is the same change there; "Choose one by one" opens those actions. Nothing here
     * has a default of its own: what is shown is what Orbit holds.
     */
    export let botId: string;
    export let botName: string;
    export let serverId: string;
    export let appName: string;
    export let onOneByOne: (row?: Row) => void;

    $: text = $LL.chat.brick.apps.directory;
    $: control = $LL.chat.brick.apps.control;
    $: held = $botToolsStore && $botToolsStore.botId === botId ? $botToolsStore : undefined;
    $: data = held?.tools[serverId];
    let failed = false;
    // The card is gone (another Brick was picked): what it was still waiting for must not claim the store for its Brick again
    let gone = false;
    onDestroy(() => (gone = true));

    async function read() {
        failed = false;
        // Claim the tools store for this Brick before asking, so another page's slow answer never takes it back
        beginBot(botId);
        try {
            const servers = await botApiService.getBotMcpServers(botId);
            if (gone) return;
            setServers(botId, servers);
            await loadServerTools(botId, serverId);
        } catch (error) {
            console.warn("Could not read what a Brick may do with an App", error);
            failed = true;
        }
    }

    // A different Brick is a new card (the page keys it by Brick), so it reads once, when it opens
    onMount(() => void read());
</script>

<section class="bc" data-testid="appBrickCard">
    <h3>{text.brickCard({ brick: botName, app: appName })}</h3>
    {#if failed}
        <p class="bc-bad" data-testid="appBrickCardFailed">{$LL.chat.brick.apps.loadFailed()}</p>
    {:else if !data}
        <p class="bc-m">{$LL.chat.brick.apps.loading()}</p>
    {:else if data.kind !== "appActions"}
        <p class="bc-m">{control.noneYet({ app: appName })}</p>
    {:else}
        <AppRows {botId} {botName} {serverId} {appName} {data} onOpenRow={(row) => onOneByOne(row)} />
        <button type="button" class="bc-link" data-testid="appBrickOneByOne" on:click={() => onOneByOne()}
            >{control.chooseOneByOne({ count: data.tools.length })}</button
        >
    {/if}
</section>

<style>
    .bc {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin: 8px 2px;
        padding: 12px 14px;
        border-radius: 14px;
        background: #1c1925;
    }
    h3 {
        margin: 0;
        font-size: 14px;
        text-transform: none;
        letter-spacing: normal;
        font-weight: 700;
        line-height: 1.3;
    }
    .bc-m {
        margin: 0;
        font-size: 12.5px;
        color: rgba(244, 242, 250, 0.6);
    }
    .bc-bad {
        margin: 0;
        font-size: 13px;
        color: #ff8a7a;
    }
    .bc-link {
        align-self: flex-start;
        margin: 0;
        padding: 8px 0;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 13.5px;
        color: #b9a6ff;
        cursor: pointer;
    }
</style>
