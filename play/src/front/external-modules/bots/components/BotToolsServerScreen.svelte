<script lang="ts">
    // One App's page (mock approved 28 Dec 2026), the same for a person's own Brick and a Brick in a room: the App and whether it
    // is connected, what the Brick may do in five rows, the actions one by one, who can use it in the room, and its own page to
    // check, edit or disconnect. The parent puts the title and the back circle up.
    import LL from "../../../../i18n/i18n-svelte";
    import AppLogo from "../../../Chat/Bricks/Apps/AppLogo.svelte";
    import { parseMapShares, whoLine, type MapShares } from "../../../Chat/Bricks/Apps/MapShare";
    import MapShareSheet from "../../../Chat/Bricks/Apps/MapShareSheet.svelte";
    import { botApiService } from "../services/BotApiService";
    import type { BotData } from "../types";
    import { beginBot, botToolsStore, loadServerTools, setServers } from "../stores/BotToolsStore";
    import { keyAppServer, type Row, type ServerTools } from "../toolsModel";
    import AppRows from "./AppRows.svelte";
    import BotMcpServersEditor from "./BotMcpServersEditor.svelte";
    import BrickAppWhoSheet from "./BrickAppWhoSheet.svelte";
    import PageButton from "./page/PageButton.svelte";
    import PageNote from "./page/PageNote.svelte";
    import { IconChevronDown } from "@wa-icons";

    export let bot: BotData;
    export let serverId: string;
    /** The App's picture, when the page it was opened from knows it */
    export let logo: string | null = null;
    /** Its name, when the page it was opened from knows it: an App with a key is not in the Brick's list of servers */
    export let appName: string | undefined = undefined;
    export let onOpenActions: (readOnly: boolean, row?: Row) => void;
    export let onOpenManage: () => void;
    /** The server was removed from here: back to the bot page */
    export let onGone: () => void;

    $: text = $LL.mapEditor.edit.bots.page.tools;
    $: words = $LL.chat.brick.apps.control;
    $: mapWords = $LL.chat.brick.apps.mapBot;
    $: botName = bot.name || "Brick";
    $: held = $botToolsStore && $botToolsStore.botId === bot.id ? $botToolsStore : undefined;
    $: data = held?.tools[serverId];
    $: listed = held?.servers?.find((one) => one.id === serverId);
    $: server = listed ?? (held?.servers && data && appName ? keyAppServer(bot.id, serverId, appName) : undefined);
    $: tools = data?.tools ?? [];
    $: serverName = server?.name ?? "";

    // Read when the page opens: another person may have moved or changed a tool since the list was last loaded
    let loadFailed = false;
    let loadedFor: string | undefined;
    $: if (`${bot.id}/${serverId}` !== loadedFor) {
        loadedFor = `${bot.id}/${serverId}`;
        retry();
        void loadShares(bot.id, serverId);
    }
    function retry() {
        loadFailed = false;
        void load(bot.id, serverId);
    }
    async function load(botId: string, id: string) {
        // Claim the store for this Brick before asking, so another page's slow answer never takes it back
        beginBot(botId);
        try {
            // The App's name and state come from the Brick's list, read first: reading it drops the actions of any server not in it
            setServers(botId, await botApiService.getBotMcpServers(botId));
            await loadServerTools(botId, id);
        } catch (error) {
            console.error("[BotToolsServerScreen] Failed to load the App:", error);
            loadFailed = true;
        }
    }

    /** Only a Brick in a room has this list; a person's own Brick has no one else to share with */
    let sharesRead: { key: string; read: MapShares | undefined } | undefined;
    $: shares = sharesRead?.key === `${bot.id}/${serverId}` ? sharesRead.read : undefined;
    $: share = shares?.shares.find((one) => one.serverId === serverId);
    $: theirs = !!share && !share.mine;
    async function loadShares(botId: string, id: string) {
        let read: MapShares | undefined;
        try {
            read = parseMapShares(await botApiService.getSharedApps(botId));
        } catch (error) {
            // Not a Brick in a room, or the list could not be read: the page is shown without who can use it
            console.warn("[BotToolsServerScreen] Could not read the shared Apps:", error);
        }
        sharesRead = { key: `${botId}/${id}`, read };
    }

    /** The sheet "who can use it", opened from the row */
    let changing = false;
    /** The same for an App of the Brick itself: opened to everyone there, or kept to the people who manage it */
    let opening = false;
    // A sign-in that is one person's works for them alone, confirmed or not: nothing to open here
    $: only = server?.onlyFor;
    $: canOpen =
        !!shares &&
        !share &&
        !only &&
        !!data &&
        data.kind !== "appActions" &&
        data.state !== "notCheckedYet" &&
        data.tools.length > 0;

    /** Words for who can use an App of the Brick itself, which was never given an audience */
    function whoIs(list: ServerTools): { title: string; hint: string } {
        const waiting = list.state === "notCheckedYet" ? [] : list.tools.filter((tool) => tool.state !== "confirmed");
        if (waiting.length > 0 && waiting.length === list.tools.length) {
            return { title: words.managersOnly({ brick: botName }), hint: "" };
        }
        return {
            title: words.everyoneThere(),
            hint: waiting.length > 0 ? words.someManagers({ brick: botName }) : words.asBefore(),
        };
    }
    $: who =
        share && shares
            ? {
                  title: share.audience === "everyone" ? words.everyoneThere() : whoLine(share, shares.roles, mapWords),
                  hint: share.audience === "onlyMe" && share.mine ? words.newStart() : "",
              }
            : shares && only
            ? {
                  title: only.you
                      ? mapWords.onlyYou()
                      : only.name
                      ? mapWords.onlyName({ name: only.name })
                      : mapWords.onlyOwner(),
                  hint: "",
              }
            : shares && data
            ? whoIs(data)
            : undefined;
    $: place = shares?.place;

    $: connection = !server
        ? undefined
        : server.signInLostAt
        ? $LL.chat.brick.apps.signInEnded()
        : server.noAnswerAt
        ? words.noAnswer()
        : server.authType === "oauth" && !server.oauthConnected
        ? mapWords.needs({ name: server.name })
        : undefined;
</script>

<div class="ts-screen" data-testid="bot-tools-server">
    {#if server}
        <div class="ts-app" data-testid="app-head">
            <AppLogo name={serverName} {logo} size={52} />
            <span class="ts-apptx">
                <b>{serverName}</b>
                {#if connection}
                    <span class="ts-bad" data-testid="app-state">{connection}</span>
                {:else}
                    <span data-testid="app-state"
                        ><em>{words.connected()}</em>{server.account
                            ? ` ${words.asAccount({ name: server.account })}`
                            : ""}</span
                    >
                {/if}
            </span>
        </div>
        {#if server.signInLostAt && !theirs}
            <PageButton go tall testId="app-sign-in-again" on:click={onOpenManage}>{words.signInAgain()}</PageButton>
        {/if}
    {/if}

    {#if !server}
        <!-- The server list is still loading, could not be read, or the server is gone -->
        {#if loadFailed}
            <p class="ts-fail" role="alert">
                {text.loadFailed()}
                <button type="button" class="ts-retry" on:click={retry}>{text.retry()}</button>
            </p>
        {/if}
    {:else if !data}
        {#if loadFailed}
            <p class="ts-fail" role="alert">
                {text.loadFailed()}
                <button type="button" class="ts-retry" on:click={retry}>{text.retry()}</button>
            </p>
        {/if}
    {:else}
        {#if share && theirs}
            <p class="ts-line" data-testid="bot-tools-owner-only">
                {mapWords.ownerOnly({ name: share.ownerName ?? "?" })}
            </p>
        {/if}
        {#if tools.length === 0}
            <PageNote>{words.noneYet({ app: serverName })}</PageNote>
        {:else}
            {#if data.truncated}
                <!-- Never a silent cut: Orbit keeps the first tools only, and says how many the App has when it knows -->
                <p class="ts-cut" data-testid="bot-tools-cut">
                    <b
                        >{data.totalSeen
                            ? words.cutOf({ shown: tools.length, total: data.totalSeen, app: serverName })
                            : words.cutFirst({ shown: tools.length, app: serverName })}</b
                    >
                    <span>{words.cutWhy()}</span>
                </p>
            {/if}
            <AppRows
                botId={bot.id}
                {botName}
                {serverId}
                appName={serverName}
                {data}
                {theirs}
                ownerName={share?.ownerName ?? null}
                tapBy={server.tapBy ?? null}
                tapName={server.tapName ?? null}
                onOpenRow={(row) => onOpenActions(theirs, row)}
            />
            <button
                type="button"
                class="ts-link strong"
                data-testid="app-one-by-one"
                on:click={() => onOpenActions(theirs)}
            >
                <span>{words.chooseOneByOne({ count: tools.length })}</span>
                <span class="ts-chev"><IconChevronDown font-size="18" /></span>
            </button>
        {/if}
        {#if who}
            <span class="ts-head">{place ? words.whoIn({ place }) : words.who()}</span>
            <div class="ts-who" data-testid="app-who">
                <span class="ts-apptx">
                    <b>{who.title}</b>
                    {#if who.hint}<span>{who.hint}</span>{/if}
                </span>
                {#if share?.mine || canOpen}
                    <button
                        type="button"
                        class="ts-change"
                        data-testid="bot-tools-share-change"
                        on:click={() => (share ? (changing = true) : (opening = true))}>{mapWords.changeWho()}</button
                    >
                {/if}
            </div>
        {/if}
        {#if tools.length === 0}
            <!-- Nothing to choose yet: its own page, where checking it reads what it can do, is here -->
            <BotMcpServersEditor botId={bot.id} {botName} {appName} onlyServerId={serverId} onRemoved={onGone} />
        {:else}
            <button type="button" class="ts-link" data-testid="app-manage" on:click={onOpenManage}>
                <span>{words.manage()}</span>
                <span class="ts-chev"><IconChevronDown font-size="18" /></span>
            </button>
        {/if}
    {/if}
</div>

{#if opening && data && shares}
    <BrickAppWhoSheet
        botId={bot.id}
        botName={shares.botName}
        {serverId}
        appName={serverName}
        place={shares.place}
        {data}
        onClose={() => (opening = false)}
        onOpened={() => (opening = false)}
    />
{/if}

{#if changing && share && shares}
    <MapShareSheet
        botId={bot.id}
        botName={shares.botName}
        connectionId={share.connectionId}
        appName={serverName}
        {share}
        roles={shares.roles}
        onClose={() => (changing = false)}
        onSaved={() => {
            changing = false;
            void loadShares(bot.id, serverId);
            retry();
        }}
    />
{/if}

<style>
    .ts-screen {
        display: flex;
        flex-direction: column;
        gap: 12px;
        color: #fff;
    }
    .ts-app {
        display: flex;
        align-items: center;
        gap: 14px;
    }
    .ts-apptx {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
    }
    .ts-apptx b {
        font-size: 16px;
        font-weight: 700;
        overflow-wrap: anywhere;
    }
    .ts-apptx span {
        font-size: 13px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.64);
        overflow-wrap: anywhere;
    }
    .ts-apptx em {
        font-style: normal;
        color: #7ee2a8;
    }
    .ts-apptx .ts-bad {
        color: #fbbf24;
    }
    .ts-line {
        margin: 0;
        font-size: 13px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.72);
    }
    .ts-cut {
        display: flex;
        flex-direction: column;
        gap: 2px;
        margin: 0;
        font-size: 12.5px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.72);
    }
    .ts-cut b {
        font-size: 13px;
        font-weight: 600;
        color: #fff;
    }
    .ts-head {
        padding: 0 6px;
        margin-bottom: -4px;
        font-size: 13px;
        font-weight: 600;
        color: rgba(244, 242, 250, 0.64);
    }
    .ts-who {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 12px 14px;
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.05);
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.06);
    }
    .ts-who b {
        font-size: 14px;
    }
    .ts-change {
        flex: none;
        min-height: 44px;
        margin: 0;
        padding: 0 4px;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 14px;
        font-weight: 700;
        color: #c9b8ff;
        cursor: pointer;
    }
    .ts-link {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        width: 100%;
        min-height: 44px;
        margin: 0;
        padding: 0 6px;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 14px;
        color: rgba(244, 242, 250, 0.82);
        text-align: start;
        cursor: pointer;
    }
    .ts-link.strong {
        font-weight: 700;
        color: #c9b8ff;
    }
    .ts-link:focus-visible,
    .ts-change:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: -2px;
    }
    .ts-chev {
        display: grid;
        place-items: center;
        flex: none;
        color: rgba(244, 242, 250, 0.64);
        transform: rotate(-90deg);
    }
    :global([dir="rtl"]) .ts-chev {
        transform: rotate(90deg);
    }
    .ts-fail {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 0;
        font-size: 12.5px;
        color: #ff8a7a;
    }
    .ts-retry {
        min-height: 44px;
        padding: 0 14px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        font: inherit;
        font-weight: 600;
        color: #fff;
        cursor: pointer;
    }
</style>
