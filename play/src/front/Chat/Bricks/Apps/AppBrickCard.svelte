<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import PageSegment from "../../../external-modules/bots/components/page/PageSegment.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import {
        beginBot,
        botToolsStore,
        chooseSetting,
        loadServerTools,
        setServers,
    } from "../../../external-modules/bots/stores/BotToolsStore";
    import {
        APP_SETTINGS,
        HEADINGS,
        SETTINGS,
        toolsUnder,
        usedHeadings,
        type Heading,
        type Setting,
    } from "../../../external-modules/bots/toolsModel";

    /**
     * What one Brick may do with the App, for each kind of action: Ask, Do or Ignore (an App added by its link keeps the words
     * its own screen has, and shows the kinds it has). The same choice the Brick's own screen and
     * its page make (the bot tools store), so a change here is the same change there; "Set each action one by one" opens that
     * screen. Nothing here has a default of its own: what is shown is what Orbit holds.
     */
    export let botId: string;
    export let botName: string;
    export let serverId: string;
    export let appName: string;
    export let onOneByOne: () => void;

    $: text = $LL.chat.brick.apps.directory;
    $: control = $LL.chat.brick.apps.control;
    $: held = $botToolsStore && $botToolsStore.botId === botId ? $botToolsStore : undefined;
    $: data = held?.tools[serverId];
    $: tools = data?.tools ?? [];
    $: actions = data?.kind === "appActions";
    $: server = $LL.mapEditor.edit.bots.page.tools;
    // A kind with no choice of its own (tools not sorted yet) is left to the one-by-one screen
    $: shown = actions ? HEADINGS : HEADINGS.filter((heading) => usedHeadings(tools).includes(heading));
    let failed = false;
    let saveFailed = false;
    // The card is gone (another Brick was picked): what it was still waiting for must not claim the store for its Brick again
    let gone = false;
    onDestroy(() => (gone = true));

    const TITLES: Record<Heading, () => string> = {
        looksUp: () => $LL.chat.brick.apps.directory.headingLookUp(),
        makesNew: () => $LL.chat.brick.apps.directory.headingMake(),
        changesThings: () => $LL.chat.brick.apps.directory.headingChange(),
        deletesOrSends: () => $LL.chat.brick.apps.directory.headingDelete(),
    };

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

    async function pick(heading: Heading, value: Setting) {
        saveFailed = false;
        try {
            await chooseSetting(botId, serverId, heading, value);
        } catch (error) {
            console.warn("Could not save the choice", error);
            saveFailed = true;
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
    {:else if !actions && tools.length === 0}
        <p class="bc-m">{control.noneYet({ app: appName })}</p>
    {:else}
        {#each shown as heading (heading)}
            {@const count = toolsUnder(tools, heading).length}
            {@const title = actions ? TITLES[heading]() : server.headings[heading].title()}
            <div class="bc-row" data-testid="appBrickCardRow" data-heading={heading}>
                <span class="bc-t">{title} <span class="bc-n">({count})</span></span>
                {#if count > 0}
                    <div class="bc-seg">
                        <PageSegment
                            label={title}
                            value={data.settings[heading]}
                            options={(actions ? APP_SETTINGS : SETTINGS).map((setting) => ({
                                value: setting,
                                label: actions ? control.choices[setting]() : server.choices[setting](),
                                testId: `appBrickCard-${heading}-${setting}`,
                            }))}
                            onPick={(value) => void pick(heading, value)}
                        />
                    </div>
                {:else}
                    <span class="bc-m">{control.nothingHere({ app: appName })}</span>
                {/if}
            </div>
        {/each}
        {#if saveFailed}<p class="bc-bad" data-testid="appBrickCardSaveFailed">
                {$LL.chat.brick.apps.workFailed()}
            </p>{/if}
        <button type="button" class="bc-link" data-testid="appBrickOneByOne" on:click={onOneByOne}
            >{text.oneByOne()}</button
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
    .bc-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 6px 12px;
        padding-top: 8px;
        border-top: 1px solid #26232f;
    }
    .bc-row:first-of-type {
        border-top: 0;
    }
    .bc-t {
        font-size: 14px;
    }
    .bc-seg {
        flex: none;
        min-width: 168px;
    }
    .bc-seg :global(.bp-seg button) {
        height: 34px;
        padding: 0 12px;
    }
    .bc-n {
        color: rgba(244, 242, 250, 0.55);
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
