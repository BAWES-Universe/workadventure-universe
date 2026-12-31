<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { get } from "svelte/store";
    import MapApps from "../../../Chat/Bricks/Apps/MapApps.svelte";
    import { parseMapShares, whoLine, type MapShares, type SharedApp } from "../../../Chat/Bricks/Apps/MapShare";
    import MapShareSheet from "../../../Chat/Bricks/Apps/MapShareSheet.svelte";
    import MapYourApps from "../../../Chat/Bricks/Apps/MapYourApps.svelte";
    import ManageMapApp from "../../../Chat/Bricks/Apps/ManageMapApp.svelte";
    import { botApiService, type McpServer, type McpServerTestResult } from "../services/BotApiService";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { toolSignInSince } from "../../../Chat/Bots/BotToolSignIn";
    import { beginBot, loadAllServerTools, setServers } from "../stores/BotToolsStore";
    import { keyAppServer } from "../toolsModel";
    import { reconnectBotServer } from "../services/reconnectServer";
    import PageButton from "./page/PageButton.svelte";
    import { IconChevronDown, IconPlus, IconTool } from "@wa-icons";

    export let botId: string;
    /** Told the servers after every load, so the Tools group can say what the bot has. */
    export let onServers: ((servers: McpServer[]) => void) | undefined = undefined;
    /** The list: one row per server, and a tap opens that server's page */
    export let onOpenServer: ((serverId: string) => void) | undefined = undefined;
    /** One server's page: only that server's address and actions (Test, Connect, Edit, Remove), no list around it */
    export let onlyServerId: string | undefined = undefined;
    /** That App's name, when the page knows it: an App with a key is not in the Brick's list, and still has its own page here */
    export let appName: string | undefined = undefined;
    /** The server was removed from its own page: go back to the list */
    export let onRemoved: (() => void) | undefined = undefined;
    /** The bot's name, for the lines that say what a lost sign-in means for it (#1819) */
    export let botName = "This Brick";
    /** Told the connected Apps the person can still add, so "More apps it can use here" does not offer them a second time */
    export let onYourApps: ((connectionIds: string[]) => void) | undefined = undefined;

    // ─── State ─────────────────────────────────────────────────────────────────────

    let servers: McpServer[] = [];
    let isLoading = true;
    let loadError: string | null = null;

    let browsing = false;
    /** Who may use each App people shared with this map Brick; none while it could not be read, or for a Brick with no map */
    let sharesRead: { botId: string; read: MapShares | undefined } | undefined;
    // Never another Brick's: what was read for the Brick on screen, or nothing
    $: shares = sharesRead?.botId === botId ? sharesRead.read : undefined;
    /** The App the sheet "who can use it" is open for */
    let sharing: { connectionId: string; name: string; share?: SharedApp } | undefined;
    let editing: McpServer | undefined;
    $: words = $LL.chat.brick.apps.mapBot;
    $: form = $LL.chat.brick.apps.mapForm;
    $: control = $LL.chat.brick.apps.control;

    function added(serverId: string) {
        browsing = false;
        void loadServers();
        onOpenServer?.(serverId);
    }

    // Test connection state
    let testingServerId: string | null = null;
    let testError: Record<string, string> = {};
    /** Why the last Test server read nothing, by server id (empty when it did): shown under the buttons so a press is never silent */
    let testProblem: Record<string, string> = {};

    // Remove confirmation state
    let removingServerId: string | null = null;
    let removingLoading = false;

    let lastBotId = "";

    // ─── Lifecycle ──────────────────────────────────────────────────────────────────

    $: if (botId && botId !== lastBotId) {
        lastBotId = botId;
        browsing = false;
        editing = undefined;
        sharing = undefined;
        void loadServers();
    }

    onMount(() => {
        // onMount is not needed — the reactive statement above already
        // triggers loadServers when botId is first assigned during init.
        // Keeping both would fire a redundant duplicate API call.

        // If this page was loaded as an OAuth popup (redirect from callback), close it
        if (window.location.search.includes("oauth=success") || window.location.search.includes("oauth=error")) {
            window.close();
        }
    });

    /** A sign-in can end long after it was started: nothing more is done for an editor that is gone */
    let gone = false;
    onDestroy(() => (gone = true));

    // ─── API calls ──────────────────────────────────────────────────────────────────

    /** False when they could not be read; `keep` then leaves what is on screen as it is */
    async function loadShares(keep = false): Promise<boolean> {
        const asked = botId;
        let read: MapShares | undefined;
        try {
            read = parseMapShares(await botApiService.getSharedApps(asked));
        } catch (error) {
            // A Brick with no map, or a person who cannot manage it, is answered 404: the list is shown without it
            console.warn("[BotMcpServersEditor] Could not read the shared Apps:", error);
        }
        if (asked !== botId || (keep && !read)) return false;
        sharesRead = { botId: asked, read };
        onYourApps?.(read?.mine.map((app) => app.connectionId) ?? []);
        return read !== undefined;
    }

    let removed = false;
    $: found = servers.filter((one) => one.id === onlyServerId);
    $: only =
        found.length > 0 || !onlyServerId || !appName || isLoading || loadError || removed
            ? found
            : [keyAppServer(botId, onlyServerId, appName)];

    async function loadServers() {
        if (!botApiService.isInitialized()) {
            loadError = words.checkFailed();
            isLoading = false;
            return;
        }

        isLoading = true;
        loadError = null;
        // Claim the Tools store now, not when the answer lands: a slow answer for a bot left behind must not take it back
        beginBot(botId);
        void loadShares();

        try {
            const asked = botId;
            const answer = await botApiService.getBotMcpServers(asked);
            if (asked !== botId) return;
            servers = answer;
            setServers(botId, servers);
            void loadAllServerTools(botId, servers);
            onServers?.(servers);
        } catch (error) {
            console.error("[BotMcpServersEditor] Error loading MCP servers:", error);
            loadError = words.checkFailed();
        } finally {
            isLoading = false;
        }
    }

    async function handleRemoveServer(serverId: string) {
        removingLoading = true;
        try {
            await botApiService.deleteBotMcpServer(botId, serverId);
            removed = removed || serverId === onlyServerId;
            servers = servers.filter((s) => s.id !== serverId);
            setServers(botId, servers);
            onServers?.(servers);
            void loadShares();
            // Clean up error state (reassign to trigger Svelte reactivity)
            testError = Object.fromEntries(Object.entries(testError).filter(([id]) => id !== serverId));
            removingServerId = null;
            onRemoved?.();
        } catch (error) {
            console.error("[BotMcpServersEditor] Error removing MCP server:", error);
            testProblem = { ...testProblem, [serverId]: words.failed() };
            removingServerId = null;
        } finally {
            removingLoading = false;
        }
    }

    async function handleTestConnection(serverId: string) {
        testingServerId = serverId;
        testProblem = { ...testProblem, [serverId]: "" };
        try {
            const rawResult = await botApiService.testBotMcpServer(botId, serverId);
            const result: McpServerTestResult = {
                success: rawResult.success === true,
                tools: (rawResult.toolNames || []).map((name: string) => ({ name })),
                error: rawResult.error || undefined,
            };

            if (result.success) {
                // Orbit only checked that the server answers. The bot server reads the whole list and saves it to Orbit
                // (#1654): that is what fills the server's page, so wait for it before reading the page again.
                const couldNotRead = words.couldNotRead();
                try {
                    const refreshed = await botApiService.refreshMcpServerTools(botId, serverId);
                    // The bot server answers 200 when it read the tools but Orbit did not get them: the page stays empty
                    if (refreshed.saved === "skipped") testProblem = { ...testProblem, [serverId]: couldNotRead };
                } catch (error) {
                    console.error("[BotMcpServersEditor] Error reading the tools of an MCP server:", error);
                    testProblem = { ...testProblem, [serverId]: couldNotRead };
                }
                // Reload servers from API to get updated lastTestResult / lastTestedAt, and the tools just saved
                void loadServers();
            } else {
                testError = { ...testError, [serverId]: words.checkFailed() };
                // Reload servers so the persisted lastTestResult (with error details) is
                // reflected immediately — otherwise the template won't render the error
                // because server.lastTestResult is still null in the cached array
                void loadServers();
            }
        } catch (error) {
            console.error("[BotMcpServersEditor] Error testing MCP server:", error);
            testError = { ...testError, [serverId]: words.checkFailed() };
            testProblem = { ...testProblem, [serverId]: words.checkFailed() };
        } finally {
            testingServerId = null;
        }
    }

    // ─── A sign-in the bot server found lost while answering (#1819) ─────────────────────

    /** When a connection stopped, in the viewer's own clock: the time today, the weekday within the week, the date for older ones. */
    function clock(iso: string): string {
        return toolSignInSince(iso, $locale);
    }

    /**
     * What the bot server last saw when it really used the server, not only the last Test. Null when it saw nothing wrong.
     * `head` is the longer line on the server's own page.
     */
    function liveLine(server: McpServer, head: boolean): string | null {
        const text = $LL.mapEditor.edit.bots.page.tools;
        if (server.signInLostAt) {
            return head
                ? text.signInExpiredAt({ time: clock(server.signInLostAt) })
                : text.signInExpiredSince({ time: clock(server.signInLostAt) });
        }
        if (server.noAnswerAt) {
            return head
                ? text.noAnswerAt({ time: clock(server.noAnswerAt) })
                : text.noAnswerShort({ time: clock(server.noAnswerAt) });
        }
        if (server.reconnectedAt && head && getStatusDot(server) === "ok") {
            return text.reconnectedAt({
                count: server.lastTestResult?.toolCount ?? 0,
                time: clock(server.reconnectedAt),
            });
        }
        return null;
    }

    // Reconnect on the server's own page: the provider's window for a sign-in, a pasted key for a key or token
    let reconnectingServerId: string | null = null;
    let reconnectBlocked = false;
    let newKey = "";
    let savingKey = false;
    let keyError = "";

    async function handleReconnect(server: McpServer) {
        if (reconnectingServerId !== null) return;
        reconnectingServerId = server.id;
        reconnectBlocked = false;
        const askedFor = botId;
        const result = await reconnectBotServer(askedFor, server.id);
        /* eslint-disable require-atomic-updates */
        reconnectBlocked = result === "blocked";
        reconnectingServerId = null;
        /* eslint-enable require-atomic-updates */
        // The provider said yes: Orbit has the new sign-in and clears the mark. Read the page again, and check the tools.
        if (result === "done" && !gone && botId === askedFor) {
            await loadServers();
            if (!gone && botId === askedFor) void handleTestConnection(server.id);
        }
    }

    async function handleSaveKey(server: McpServer) {
        const key = newKey.trim();
        if (!key || savingKey) return;
        savingKey = true;
        keyError = "";
        try {
            // Only the key is sent: the rest of the server stays as it is
            await botApiService.updateBotMcpServer(botId, server.id, { authConfig: key });
            // eslint-disable-next-line require-atomic-updates
            newKey = "";
            await loadServers();
            void handleTestConnection(server.id);
        } catch (error) {
            console.error("[BotMcpServersEditor] Could not save the new key:", error);
            keyError = get(LL).mapEditor.edit.bots.page.tools.couldntSaveKey();
        } finally {
            // eslint-disable-next-line require-atomic-updates
            savingKey = false;
        }
    }

    function shareOf(server: McpServer, from: MapShares | undefined): SharedApp | undefined {
        return from?.shares.find((share) => share.serverId === server.id);
    }

    function accountLine(share: SharedApp): string {
        return share.mine ? words.yourAccount() : words.theirAccount({ name: share.ownerName ?? "?" });
    }

    function statusLine(server: McpServer, head = false): string {
        const live = liveLine(server, head);
        if (live) return live;
        const result = server.lastTestResult;
        if (server.authType === "oauth" && !server.oauthConnected) return words.needs({ name: server.name });
        if (!result) return words.notTested();
        if (!result.success) return testError[server.id] || words.checkFailed();
        return form.connectedThings({ count: result.toolCount ?? 0 });
    }

    function getStatusDot(server: McpServer): string {
        if (server.signInLostAt || server.noAnswerAt) return "failed";
        const result = server.lastTestResult;
        if (!result) return "untested";
        return result.success ? "ok" : "failed";
    }
</script>

<div class="mcp">
    {#if isLoading}
        <div class="mcp-row mcp-loading" aria-busy="true">
            <div class="mcp-tx"><span class="mcp-bar" /><span class="mcp-bar short" /></div>
        </div>
    {:else if loadError}
        <div class="mcp-row">
            <div class="mcp-tx">
                <div class="mcp-m mcp-bad">{loadError}</div>
            </div>
            <PageButton on:click={loadServers}>{form.tryAgain()}</PageButton>
        </div>
    {:else if onlyServerId}
        <!-- One App's own page: check it, sign in again, edit or disconnect it -->
        {#each only as server (server.id)}
            {@const share = shareOf(server, shares)}
            {@const theirs = !!share && !share.mine}
            {@const canCheck = !theirs && !server.keyApp && (server.authType !== "oauth" || !!server.oauthConnected)}
            <div class="mcp-body mcp-single" data-testid="bot-tools-server-head">
                <div class="mcp-state">
                    <i class="mcp-dot-inline {getStatusDot(server)}" />
                    <span
                        class:mcp-bad={getStatusDot(server) === "failed" && !liveLine(server, true)}
                        class:mcp-live={!!liveLine(server, true)}>{statusLine(server, true)}</span
                    >
                </div>
                {#if server.serverUrl}<div class="mcp-url" title={server.serverUrl}>{server.serverUrl}</div>{/if}
                {#if server.signInLostAt}
                    <!-- The bot server found the sign-in refused while answering -->
                    <p class="mcp-why">
                        {$LL.mapEditor.edit.bots.page.tools.untilReconnected({ bot: botName, server: server.name })}
                    </p>
                    {#if server.authType === "oauth" && !theirs}
                        <PageButton
                            go
                            tall
                            testId="bot-reconnect"
                            disabled={reconnectingServerId !== null}
                            on:click={() => handleReconnect(server)}
                            >{reconnectingServerId === server.id
                                ? $LL.mapEditor.edit.bots.page.tools.waitingFor({ server: server.name })
                                : $LL.mapEditor.edit.bots.page.tools.reconnectServer({
                                      server: server.name,
                                  })}</PageButton
                        >
                        <span class="mcp-hint"
                            >{reconnectingServerId === server.id
                                ? $LL.mapEditor.edit.bots.page.tools.finishInWindow({ server: server.name })
                                : reconnectBlocked
                                ? $LL.mapEditor.edit.bots.page.tools.signInWindowFailed()
                                : $LL.mapEditor.edit.bots.page.tools.opensSignIn({
                                      server: server.name,
                                      bot: botName,
                                  })}</span
                        >
                    {:else if (server.authType === "bearer" || server.authType === "api-key") && (server.mapApp || !server.connectionId)}
                        <label class="mcp-keylab" for="mcp-newkey"
                            >{server.authType === "bearer"
                                ? $LL.mapEditor.edit.bots.page.tools.newToken({ server: server.name })
                                : $LL.mapEditor.edit.bots.page.tools.newApiKey({ server: server.name })}</label
                        >
                        <input
                            id="mcp-newkey"
                            class="mcp-input mcp-key"
                            type="password"
                            autocomplete="off"
                            placeholder={$LL.mapEditor.edit.bots.page.tools.pasteItHere()}
                            bind:value={newKey}
                        />
                        <PageButton
                            go
                            tall
                            testId="bot-save-key"
                            disabled={savingKey || !newKey.trim()}
                            on:click={() => handleSaveKey(server)}
                            >{savingKey
                                ? $LL.mapEditor.edit.bots.page.tools.saving()
                                : $LL.mapEditor.edit.bots.page.tools.saveAndCheck()}</PageButton
                        >
                        <span class="mcp-hint"
                            >{keyError || $LL.mapEditor.edit.bots.page.tools.replacesOldKey({ bot: botName })}</span
                        >
                    {:else}
                        <span class="mcp-hint"
                            >{$LL.mapEditor.edit.bots.page.tools.asksForSignIn({ server: server.name })}</span
                        >
                    {/if}
                {/if}
                {#if testProblem[server.id]}
                    <div class="mcp-m mcp-bad" role="alert" data-testid="bot-test-problem">
                        {testProblem[server.id]}
                    </div>
                {/if}
                <div class="mcp-list">
                    {#if canCheck}
                        <button
                            type="button"
                            class="mcp-line"
                            data-testid="bot-test-server"
                            on:click={() => handleTestConnection(server.id)}
                            disabled={testingServerId === server.id}
                        >
                            <b>{testingServerId === server.id ? words.testing() : control.checkItWorks()}</b>
                            <span>{control.checkLine()}</span>
                        </button>
                    {/if}
                    {#if !theirs && server.authType === "oauth" && !server.signInLostAt}
                        <button
                            type="button"
                            class="mcp-line"
                            data-testid="bot-sign-in-again"
                            on:click={() => handleReconnect(server)}
                            disabled={reconnectingServerId !== null}
                        >
                            <b
                                >{reconnectingServerId === server.id
                                    ? form.waiting()
                                    : server.oauthConnected
                                    ? control.signInAgain()
                                    : words.connect()}</b
                            >
                            <span
                                >{reconnectBlocked
                                    ? $LL.mapEditor.edit.bots.page.tools.signInWindowFailed()
                                    : control.signInHint()}</span
                            >
                        </button>
                    {/if}
                    {#if server.mapApp || !server.connectionId}
                        <button
                            data-testid="edit-map-app"
                            type="button"
                            class="mcp-line"
                            on:click={() => (editing = server)}
                        >
                            <b>{control.edit()}</b>
                            <span>{control.editLine()}</span>
                        </button>
                    {/if}
                </div>
                <div class="mcp-list">
                    <button
                        type="button"
                        class="mcp-line"
                        data-testid="bot-disconnect"
                        aria-expanded={removingServerId === server.id}
                        on:click={() => (removingServerId = server.id)}
                    >
                        <b class="mcp-bad">{control.disconnect()}</b>
                        <span>{control.disconnectLine({ brick: botName, app: server.name })}</span>
                    </button>
                    {#if removingServerId === server.id}
                        <div class="mcp-sure">
                            <span class="mcp-m">{words.confirm({ name: server.name })}</span>
                            <button
                                type="button"
                                class="mcp-chip mcp-bad"
                                data-testid="bot-disconnect-yes"
                                on:click={() => handleRemoveServer(server.id)}
                                disabled={removingLoading}
                            >
                                {words.confirmYes()}
                            </button>
                            <button type="button" class="mcp-chip" on:click={() => (removingServerId = null)}
                                >{form.cancel()}</button
                            >
                        </div>
                    {/if}
                </div>
            </div>
        {/each}
    {:else if servers.length === 0}
        <div class="mcp-row">
            <span class="mcp-ico"><IconTool font-size="20" /></span>
            <div class="mcp-tx">
                <div class="mcp-t">{words.noApps()}</div>
                <div class="mcp-m mcp-wrap">{words.browse()}</div>
            </div>
            <PageButton testId="bot-add-tool" on:click={() => (browsing = true)}
                ><IconPlus font-size="16" />{words.add()}</PageButton
            >
        </div>
    {:else}
        <!-- The list's own heading carries Add, so it sits where the list starts rather than after it -->
        <div class="mcp-head">
            <span class="mcp-label"
                >{shares ? words.appsOn({ name: shares.botName }) : `${words.title()} · ${servers.length}`}</span
            >
            <PageButton testId="bot-add-tool" on:click={() => (browsing = true)}
                ><IconPlus font-size="16" />{words.add()}</PageButton
            >
        </div>
        <!-- One row per server: tapping it opens the server's own page, where its tools sit under four headings -->
        {#each servers as server (server.id)}
            {@const share = shareOf(server, shares)}
            <button
                type="button"
                class="mcp-row mcp-toggle"
                data-testid="bot-tools-server-{server.id}"
                on:click={() => onOpenServer?.(server.id)}
            >
                <span class="mcp-ico">
                    <IconTool font-size="20" />
                    <i class="mcp-dot {getStatusDot(server)}" />
                </span>
                <span class="mcp-tx">
                    <span class="mcp-t"
                        >{server.name}{#if share && shares}<span class="mcp-who">
                                &nbsp;· {whoLine(share, shares.roles, words)}</span
                            >{/if}</span
                    >
                    <span
                        class="mcp-m"
                        class:mcp-bad={getStatusDot(server) === "failed" && !liveLine(server, false)}
                        class:mcp-live={!!liveLine(server, false)}
                        >{share && getStatusDot(server) !== "failed" ? accountLine(share) : statusLine(server)}</span
                    >
                </span>
                <span class="mcp-chev"><IconChevronDown font-size="18" /></span>
            </button>
        {/each}
    {/if}
    {#if !onlyServerId && !isLoading && !loadError}
        <MapYourApps apps={shares?.mine ?? []} onAdd={(app) => (sharing = app)} />
    {/if}
</div>

{#key botId}
    {#if sharing && shares}
        <MapShareSheet
            {botId}
            botName={shares.botName}
            connectionId={sharing.connectionId}
            appName={sharing.name}
            share={sharing.share}
            roles={shares.roles}
            onClose={() => (sharing = undefined)}
            onSaved={() => {
                sharing = undefined;
                void loadServers();
            }}
        />
    {:else if browsing}
        <MapApps
            {botId}
            onDone={added}
            onClose={() => {
                browsing = false;
                void loadServers();
            }}
        />
    {:else if editing}
        <ManageMapApp
            {botId}
            server={editing}
            onClose={() => (editing = undefined)}
            onSaved={() => {
                editing = undefined;
                void loadServers();
            }}
        />
    {/if}
{/key}

<style>
    .mcp-list {
        display: flex;
        flex-direction: column;
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.05);
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.06);
    }
    .mcp-list:empty {
        display: none;
    }
    .mcp-line {
        display: flex;
        flex-direction: column;
        width: 100%;
        min-height: 56px;
        margin: 0;
        padding: 10px 14px;
        border: 0;
        background: transparent;
        font: inherit;
        color: #fff;
        text-align: start;
        cursor: pointer;
    }
    .mcp-line + .mcp-line {
        border-top: 1px solid rgba(255, 255, 255, 0.08);
    }
    .mcp-line b {
        font-size: 14px;
        font-weight: 650;
    }
    .mcp-line span {
        font-size: 12.5px;
        line-height: 1.35;
        color: rgba(244, 242, 250, 0.64);
    }
    .mcp-line:disabled {
        opacity: 0.6;
        cursor: default;
    }
    .mcp-line:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: -2px;
    }
    .mcp-sure {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        padding: 0 14px 12px;
    }
    .mcp {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    /* The list's heading: how many, and Add */
    .mcp-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 0 0 0 8px;
    }
    .mcp-label {
        font-size: 12.5px;
        font-weight: 600;
        color: rgba(244, 242, 250, 0.64);
    }
    /* A server is one row; tapping it opens its own page */
    .mcp-row {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 6px 8px;
        border-radius: 12px;
    }
    .mcp-toggle {
        width: 100%;
        margin: 0;
        border: 0;
        background: transparent;
        font: inherit;
        color: #fff;
        text-align: start;
        cursor: pointer;
    }
    @media (hover: hover) {
        .mcp-toggle:hover {
            background: rgba(255, 255, 255, 0.05);
        }
    }
    .mcp-toggle:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: -2px;
    }
    .mcp-chev {
        flex: none;
        display: grid;
        color: rgba(244, 242, 250, 0.64);
        transform: rotate(-90deg);
    }
    :global([dir="rtl"]) .mcp-chev {
        transform: rotate(90deg);
    }
    /* What still needs checking sits quietly in the row's own line, in the colour the page uses for "look at this" */
    /* A server's own page: its state, address and actions, with 44 px taps */
    .mcp-body.mcp-single {
        padding: 0;
        gap: 10px;
    }
    /* A sign-in the bot server found lost (#1819) */
    .mcp-tx .mcp-live,
    .mcp-live {
        color: #fff;
        font-weight: 600;
    }
    .mcp-why {
        margin: 0;
        font-size: 13px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.86);
    }
    .mcp-hint {
        font-size: 12.5px;
        line-height: 1.35;
        color: rgba(244, 242, 250, 0.64);
    }
    .mcp-keylab {
        font-size: 13px;
        font-weight: 600;
    }
    .mcp-key {
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.14);
        height: 44px;
        padding: 0 12px;
        border-radius: 12px;
        color: #fff;
    }
    .mcp-single :global(.bp-btn.tall) {
        width: 100%;
    }
    .mcp-state {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 14px;
        color: rgba(244, 242, 250, 0.86);
    }
    .mcp-dot-inline {
        flex: none;
        width: 10px;
        height: 10px;
        border-radius: 50%;
    }
    .mcp-dot-inline.untested {
        background: rgba(244, 242, 250, 0.42);
    }
    .mcp-dot-inline.ok {
        background: #34d399;
    }
    .mcp-dot-inline.failed {
        background: #ff705c;
    }
    .mcp-single .mcp-chip {
        height: 44px;
        padding: 0 16px;
        font-size: 14px;
        font-weight: 600;
    }
    .mcp-body {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 2px 10px 0 50px;
    }
    .mcp-url {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 12px;
        color: rgba(244, 242, 250, 0.5);
    }
    /* Plain white icon, like the menu: no tile behind it. */
    .mcp-ico {
        position: relative;
        display: grid;
        place-items: center;
        flex: none;
        width: 32px;
        height: 32px;
        color: rgba(255, 255, 255, 0.85);
    }
    .mcp-dot {
        position: absolute;
        right: -2px;
        bottom: -2px;
        width: 10px;
        height: 10px;
        border-radius: 50%;
        box-shadow: 0 0 0 2px #1f1c2f;
    }
    .mcp-dot.untested {
        background: rgba(244, 242, 250, 0.42);
    }
    .mcp-dot.ok {
        background: #34d399;
    }
    .mcp-dot.failed {
        background: #ff705c;
    }
    .mcp-tx {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
    }
    .mcp-t,
    .mcp-tx .mcp-m {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .mcp-tx .mcp-wrap {
        white-space: normal;
    }
    .mcp-t {
        font-size: 14px;
        font-weight: 600;
    }
    .mcp-who {
        color: #c4b5fd;
    }
    .mcp-m {
        font-size: 12.5px;
        line-height: 1.3;
        color: rgba(244, 242, 250, 0.64);
    }
    .mcp-bad {
        color: #ff8a7a;
    }
    .mcp-good {
        color: #6ee7b7;
    }
    .mcp-chip {
        display: inline-flex;
        align-items: center;
        height: 28px;
        margin: 0;
        padding: 0 11px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.18);
        font: inherit;
        font-size: 12.5px;
        font-weight: 500;
        color: #fff;
        white-space: nowrap;
        cursor: pointer;
    }
    .mcp-chip.mcp-bad {
        color: #ff8a7a;
    }
    .mcp-chip.mcp-good {
        color: #6ee7b7;
    }
    .mcp-chip:disabled {
        opacity: 0.5;
        cursor: default;
    }
    @media (hover: hover) {
        .mcp-chip:not(:disabled):hover {
            background: rgba(255, 255, 255, 0.12);
        }
    }
    .mcp-chip:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .mcp-loading .mcp-tx {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .mcp-bar {
        display: block;
        height: 10px;
        width: 70%;
        border-radius: 5px;
        background: rgba(255, 255, 255, 0.08);
    }
    .mcp-bar.short {
        width: 45%;
    }
</style>
