<script lang="ts">
    import { onMount, onDestroy, afterUpdate } from "svelte";
    import { get } from "svelte/store";
    import {
        botApiService,
        type McpServer,
        type CreateMcpServerDto,
        type McpServerTestResult,
    } from "../services/BotApiService";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { toolSignInSince } from "../../../Chat/Bots/BotToolSignIn";
    import { beginBot, botToolsStore, loadAllServerTools, setServers } from "../stores/BotToolsStore";
    import { toCheck } from "../toolsModel";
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
    /** The server was removed from its own page: go back to the list */
    export let onRemoved: (() => void) | undefined = undefined;
    /** The bot's name, for the lines that say what a lost sign-in means for it (#1819) */
    export let botName = "This Brick";

    // ─── State ─────────────────────────────────────────────────────────────────────

    let servers: McpServer[] = [];
    let isLoading = true;
    let loadError: string | null = null;

    // Modal state
    let showModal = false;
    let editingServer: McpServer | null = null; // null = add mode, non-null = edit mode
    let modalName = "";
    let modalServerUrl = "";
    let modalAuthType: "none" | "bearer" | "api-key" | "oauth" = "none";
    let modalAuthConfig = "";
    let modalOauthAuthorizeUrl = "";
    let modalOauthTokenUrl = "";
    let modalOauthClientId = "";
    let modalOauthClientSecret = "";
    let modalOauthScopes = "";
    let modalHeaders: { key: string; value: string }[] = [];
    // The saved header values were emptied because the address changed, to be typed again for the new one
    let headersAskedAgain = false;
    let modalLoading = false;
    let modalError: string | null = null;

    let editingExistingOauth = false;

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
        void loadServers();
    }

    // Track the previous connecting server ID to detect when a flow completes
    // (regardless of how — postMessage, manual close, error, timeout).
    let _prevConnectingServerId: string | null = null;

    // When oauthConnectingServerId transitions from a value to null, reload
    // servers to pick up the updated oauthConnected / test result state.
    // This single reactive statement covers ALL exit paths, eliminating the
    // need to duplicate loadServers() calls in every handler.
    function refreshServersOnFlowComplete(prevServerId: string) {
        void loadServers().then(() => {
            const server = servers.find((s) => s.id === prevServerId);
            if (server?.oauthConnected) {
                void handleTestConnection(server.id);
            }
        });
    }

    $: {
        const prev = _prevConnectingServerId;
        _prevConnectingServerId = oauthConnectingServerId;
        if (prev !== null && oauthConnectingServerId === null) {
            refreshServersOnFlowComplete(prev);
        }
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

    // ─── API calls ──────────────────────────────────────────────────────────────────

    async function loadServers() {
        if (!botApiService.isInitialized()) {
            loadError = "Brick API service not initialized";
            isLoading = false;
            return;
        }

        isLoading = true;
        loadError = null;
        // Claim the Tools store now, not when the answer lands: a slow answer for a bot left behind must not take it back
        beginBot(botId);

        try {
            servers = await botApiService.getBotMcpServers(botId);
            setServers(botId, servers);
            void loadAllServerTools(botId, servers);
            onServers?.(servers);
        } catch (error) {
            console.error("[BotMcpServersEditor] Error loading MCP servers:", error);
            loadError = "Failed to load MCP servers";
        } finally {
            isLoading = false;
        }
    }

    function openAddModal() {
        editingServer = null;
        modalName = "";
        modalServerUrl = "";
        modalAuthType = "none";
        modalAuthConfig = "";
        modalOauthAuthorizeUrl = "";
        modalOauthTokenUrl = "";
        modalOauthClientId = "";
        modalOauthClientSecret = "";
        modalOauthScopes = "";
        modalHeaders = [];
        headersAskedAgain = false;
        modalError = null;
        showModal = true;
    }

    function openEditModal(server: McpServer) {
        editingServer = server;
        modalName = server.name;
        modalServerUrl = server.serverUrl;
        modalAuthType = server.authType;
        modalAuthConfig = server.authConfig || "";
        // OAuth config is encrypted — can't pre-populate individual fields.
        // Reset to empty so handleSaveServer's hasOAuthInput check works correctly.
        modalOauthAuthorizeUrl = "";
        modalOauthTokenUrl = "";
        modalOauthClientId = "";
        modalOauthClientSecret = "";
        modalOauthScopes = "";
        modalHeaders = server.headers ? Object.entries(server.headers).map(([key, value]) => ({ key, value })) : [];
        headersAskedAgain = false;
        modalError = null;
        showModal = true;

        // When editing an existing OAuth server, seed afterUpdate prev values
        // so it doesn't trigger a stale OAuth discovery. The server is already
        // configured and working — re-discovering is unnecessary and can fail
        // if the provider is temporarily unreachable (Attio, etc.), showing
        // a misleading "not found" error.
        if (server.authType === "oauth") {
            if (server.oauthConnected) {
                // Connected server — show badge, no editable OAuth fields
                editingExistingOauth = true;
                _prevOauthAuthType = server.authType;
                _prevOauthServerUrl = server.serverUrl;
                oauthDiscoveryState = "discovered";
                discoveryRegistrationStatus = null;
            }
            // Not connected — let afterUpdate trigger discovery normally,
            // form fields will show for manual setup
        }
    }

    function closeModal() {
        showModal = false;
        editingServer = null;
        modalLoading = false;
        modalError = null;
        // Reset OAuth state to prevent stale values bleeding into next modal open
        modalAuthType = "none";
        modalServerUrl = "";
        modalOauthAuthorizeUrl = "";
        modalOauthTokenUrl = "";
        modalOauthClientId = "";
        modalOauthClientSecret = "";
        modalOauthScopes = "";
        // Cancel any in-flight or pending discovery before resetting state
        if (discoveryAbortController) {
            discoveryAbortController.abort();
            discoveryAbortController = null;
        }
        if (discoveryDebounceTimer) {
            clearTimeout(discoveryDebounceTimer);
            discoveryDebounceTimer = null;
        }
        oauthDiscoveryState = "idle";
        discoveryRegistrationStatus = null;
        editingExistingOauth = false;
        _prevOauthAuthType = null;
        _prevOauthServerUrl = null;
    }

    const addressOf = (url: string): string => {
        try {
            return new URL(url).href;
        } catch {
            return url;
        }
    };

    /**
     * Extra headers were given for one address, so a new one does not get them unasked: their saved values are emptied for the
     * person to type again (or remove the row). Going back to the old address brings them back. True = ask before saving.
     */
    function headersMustBeGivenAgain(): boolean {
        const saved: Record<string, string> = editingServer?.headers ?? {};
        const moved = !!editingServer && addressOf(modalServerUrl.trim()) !== addressOf(editingServer.serverUrl);
        const isSaved = (key: string) => Object.prototype.hasOwnProperty.call(saved, key);
        if (!moved) {
            if (headersAskedAgain) {
                modalHeaders = modalHeaders.map((h) =>
                    isSaved(h.key) && !h.value ? { key: h.key, value: saved[h.key] } : h
                );
                headersAskedAgain = false;
            }
            return false;
        }
        const waiting = modalHeaders.some(
            (h) => isSaved(h.key) && (headersAskedAgain ? !h.value.trim() : h.value === saved[h.key])
        );
        if (waiting && !headersAskedAgain) {
            modalHeaders = modalHeaders.map((h) =>
                isSaved(h.key) && h.value === saved[h.key] ? { key: h.key, value: "" } : h
            );
            headersAskedAgain = true;
        }
        return waiting;
    }

    async function handleSaveServer() {
        // Validate
        if (!modalName.trim()) {
            modalError = "Server name is required";
            return;
        }
        if (!modalServerUrl.trim()) {
            modalError = "Server URL is required";
            return;
        }
        if (headersMustBeGivenAgain()) {
            modalError = $LL.mapEditor.edit.bots.page.tools.headersForNewAddress();
            return;
        }

        modalLoading = true;
        modalError = null;

        try {
            const data: CreateMcpServerDto = {
                name: modalName.trim(),
                serverUrl: modalServerUrl.trim(),
                authType: modalAuthType,
            };
            if (modalAuthType === "oauth") {
                if (editingServer && (editingServer.authType as string) === "oauth") {
                    // When editing an existing OAuth server, preserve existing
                    // encrypted credentials/tokens. For connected servers, there are
                    // no editable OAuth fields (scopes/credentials are set at authorization
                    // time). For disconnected, authConfig comes from the else branch.
                    if (editingExistingOauth) {
                        // Connected OAuth server — no editable fields besides name/headers.
                        // Scopes and credentials are set at authorization time and cannot be
                        // changed without re-authorizing (per OAuth spec / industry pattern).
                        // authConfig is omitted → backend preserves existing value.
                        //
                        // If the URL changed, the old authConfig (tokens/credentials) would be
                        // preserved against the new URL — a mismatch that breaks connectivity.
                        // Require the user to revert the URL or re-authorize.
                        if (modalServerUrl.trim() !== editingServer.serverUrl) {
                            modalError =
                                "Cannot change the URL of a connected OAuth server. " +
                                "Revert the URL or disconnect and re-authorize with the new provider.";
                            modalLoading = false;
                            return;
                        }
                    } else {
                        // Editing a disconnected OAuth server — the user originally
                        // configured this server's OAuth credentials. The edit modal
                        // resets all OAuth fields to empty (they're encrypted and
                        // can't be pre-populated). Discovery auto-fills them after
                        // a 500ms debounce, but the user might save before it runs.
                        //
                        // If the URL changed and discovery hasn't completed yet,
                        // block the save — otherwise the backend preserves the old
                        // authConfig against the new URL (mismatched credentials).
                        if (
                            modalServerUrl.trim() !== editingServer.serverUrl &&
                            oauthDiscoveryState !== "discovered" &&
                            !modalOauthAuthorizeUrl.trim() &&
                            !modalOauthTokenUrl.trim()
                        ) {
                            modalError =
                                oauthDiscoveryState === "not_found"
                                    ? "Could not auto-discover OAuth endpoints for this URL. " +
                                      "Fill in the OAuth fields manually to continue."
                                    : "OAuth discovery is still in progress for the new server URL. " +
                                      "Wait for auto-discovery or fill in the OAuth fields manually.";
                            modalLoading = false;
                            return;
                        }
                        // Only check Client ID/Secret for manual discovery — auto fills them
                        // from the API response (may be null for PKCE public clients)
                        const hasOAuthInput =
                            modalOauthAuthorizeUrl.trim() ||
                            modalOauthTokenUrl.trim() ||
                            (discoveryRegistrationStatus !== "auto" &&
                                (modalOauthClientId.trim() || modalOauthClientSecret.trim())) ||
                            modalOauthScopes.trim();
                        if (hasOAuthInput) {
                            // Validate required fields before serializing — a partial
                            // object would overwrite the existing complete authConfig.
                            if (discoveryRegistrationStatus !== "auto") {
                                if (
                                    !modalOauthAuthorizeUrl.trim() ||
                                    !modalOauthTokenUrl.trim() ||
                                    !modalOauthClientId.trim() ||
                                    !modalOauthClientSecret.trim()
                                ) {
                                    modalError =
                                        "Authorize URL, Token URL, Client ID, and Client Secret are required for OAuth authentication";
                                    modalLoading = false;
                                    return;
                                }
                            } else if (!modalOauthAuthorizeUrl.trim() || !modalOauthTokenUrl.trim()) {
                                modalError = "Authorize URL and Token URL are required for OAuth authentication";
                                modalLoading = false;
                                return;
                            }
                            data.authConfig = JSON.stringify({
                                authorizeUrl: modalOauthAuthorizeUrl.trim(),
                                tokenUrl: modalOauthTokenUrl.trim(),
                                clientId:
                                    discoveryRegistrationStatus === "auto" && !modalOauthClientId.trim()
                                        ? null
                                        : modalOauthClientId.trim(),
                                clientSecret:
                                    discoveryRegistrationStatus === "auto" && !modalOauthClientSecret.trim()
                                        ? null
                                        : modalOauthClientSecret.trim(),
                                scopes: modalOauthScopes.trim(),
                            });
                        }
                    }
                    // If preserveExisting or no input, authConfig is omitted → server preserves existing value
                } else {
                    // When creating, require OAuth fields
                    // For auto-discovered public clients (PKCE), clientId/clientSecret are managed server-side
                    if (discoveryRegistrationStatus !== "auto") {
                        if (
                            !modalOauthAuthorizeUrl.trim() ||
                            !modalOauthTokenUrl.trim() ||
                            !modalOauthClientId.trim() ||
                            !modalOauthClientSecret.trim()
                        ) {
                            modalError =
                                "Authorize URL, Token URL, Client ID, and Client Secret are required for OAuth authentication";
                            modalLoading = false;
                            return;
                        }
                    } else if (!modalOauthAuthorizeUrl.trim() || !modalOauthTokenUrl.trim()) {
                        // Even for auto-discovered servers, authorize and token URLs are always required
                        modalError = "Authorize URL and Token URL are required for OAuth authentication";
                        modalLoading = false;
                        return;
                    }
                    data.authConfig = JSON.stringify({
                        authorizeUrl: modalOauthAuthorizeUrl.trim(),
                        tokenUrl: modalOauthTokenUrl.trim(),
                        clientId:
                            discoveryRegistrationStatus === "auto" && !modalOauthClientId.trim()
                                ? null
                                : modalOauthClientId.trim(),
                        clientSecret:
                            discoveryRegistrationStatus === "auto" && !modalOauthClientSecret.trim()
                                ? null
                                : modalOauthClientSecret.trim(),
                        scopes: modalOauthScopes.trim(),
                    });
                }
            } else if (modalAuthType !== "none" && modalAuthConfig.trim()) {
                data.authConfig = modalAuthConfig.trim();
            }
            const filtered = modalHeaders.filter((h) => h.key.trim());
            if (filtered.length > 0) {
                data.headers = Object.fromEntries(filtered.map((h) => [h.key.trim(), h.value]));
            } else {
                data.headers = {};
            }

            if (editingServer) {
                // Update existing server
                const updated = await botApiService.updateBotMcpServer(botId, editingServer.id, data);
                servers = servers.map((s) => (s.id === updated.id ? updated : s));
                setServers(botId, servers);
                // Editing a server can change what its tools are allowed to do: read them again
                void loadAllServerTools(botId, [updated]);
            } else {
                // Create new server
                const created = await botApiService.createBotMcpServer(botId, data);
                servers = [...servers, created];
                setServers(botId, servers);
                void loadAllServerTools(botId, [created]);
            }

            closeModal();
        } catch (error) {
            console.error("[BotMcpServersEditor] Error saving MCP server:", error);
            modalError = `Failed to save server: ${error instanceof Error ? error.message : "Unknown error"}`;
        } finally {
            modalLoading = false;
        }
    }

    async function handleRemoveServer(serverId: string) {
        removingLoading = true;
        try {
            await botApiService.deleteBotMcpServer(botId, serverId);
            servers = servers.filter((s) => s.id !== serverId);
            setServers(botId, servers);
            onServers?.(servers);
            // Clean up error state (reassign to trigger Svelte reactivity)
            testError = Object.fromEntries(Object.entries(testError).filter(([id]) => id !== serverId));
            removingServerId = null;
            onRemoved?.();
        } catch (error) {
            console.error("[BotMcpServersEditor] Error removing MCP server:", error);
            removingServerId = null;
        } finally {
            removingLoading = false;
        }
    }

    async function refreshToolList(serverId: string) {
        // Orbit only checked that the server answers. The bot server reads the whole list and saves it to Orbit
        // (#1654): that is what fills the server's page, so wait for it before reading the page again.
        const couldNotRead = $LL.mapEditor.edit.bots.page.tools.readToolsFailed();
        try {
            const refreshed = await botApiService.refreshMcpServerTools(botId, serverId);
            // The bot server answers 200 when it read the tools but Orbit did not get them: the page stays empty
            if (refreshed.saved === "skipped") testProblem = { ...testProblem, [serverId]: couldNotRead };
        } catch (error) {
            console.error("[BotMcpServersEditor] Error reading the tools of an MCP server:", error);
            testProblem = { ...testProblem, [serverId]: couldNotRead };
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
                await refreshToolList(serverId);
                // Reload servers from API to get updated lastTestResult / lastTestedAt, and the tools just saved
                void loadServers();
            } else {
                testError = { ...testError, [serverId]: result.error || $LL.mapEditor.edit.bots.page.tools.connectionFailed() };
                // Reload servers so the persisted lastTestResult (with error details) is
                // reflected immediately — otherwise the template won't render the error
                // because server.lastTestResult is still null in the cached array
                void loadServers();
            }
        } catch (error) {
            console.error("[BotMcpServersEditor] Error testing MCP server:", error);
            testError = { ...testError, [serverId]: $LL.mapEditor.edit.bots.page.tools.testFailed() };
            testProblem = { ...testProblem, [serverId]: $LL.mapEditor.edit.bots.page.tools.testFailed() };
        } finally {
            testingServerId = null;
        }
    }

    // OAuth flow state (per-server, like testingServerId)
    let oauthConnectingServerId: string | null = null;
    let oauthCleanup: (() => void) | null = null;

    // OAuth discovery state
    let oauthDiscoveryState: "idle" | "discovering" | "discovered" | "not_found" = "idle";
    let discoveryRegistrationStatus: "auto" | "manual" | null = null;
    let discoveryAbortController: AbortController | null = null;
    let discoveryDebounceTimer: ReturnType<typeof setTimeout> | null = null;

    // Track previous values to detect changes in afterUpdate
    let _prevOauthAuthType: string | null = null;
    let _prevOauthServerUrl: string | null = null;

    afterUpdate(() => {
        if (_prevOauthAuthType === modalAuthType && _prevOauthServerUrl === modalServerUrl) {
            return;
        }
        _prevOauthAuthType = modalAuthType;
        _prevOauthServerUrl = modalServerUrl;

        if (discoveryDebounceTimer) {
            clearTimeout(discoveryDebounceTimer);
            discoveryDebounceTimer = null;
        }

        // Abort any in-flight discovery request — the URL or auth type has
        // changed, so stale results from a prior request would populate the
        // form with wrong data.
        if (discoveryAbortController) {
            discoveryAbortController.abort();
            discoveryAbortController = null;
        }

        if (modalAuthType === "oauth" && modalServerUrl.trim()) {
            if (!/^https?:\/\/.+/i.test(modalServerUrl.trim())) {
                oauthDiscoveryState = "idle";
                discoveryRegistrationStatus = null;
            } else {
                // Reset state and clear form fields until new discovery
                // completes — stale auto-filled values from the old URL
                // would bypass the save guard and let mismatched credentials
                // through.
                oauthDiscoveryState = "idle";
                discoveryRegistrationStatus = null;
                modalOauthAuthorizeUrl = "";
                modalOauthTokenUrl = "";
                modalOauthClientId = "";
                modalOauthClientSecret = "";
                modalOauthScopes = "";
                discoveryDebounceTimer = setTimeout(() => {
                    void discoverOAuthEndpoints();
                }, 500);
            }
        } else {
            oauthDiscoveryState = "idle";
            discoveryRegistrationStatus = null;
        }
    });

    onDestroy(() => {
        if (discoveryDebounceTimer) clearTimeout(discoveryDebounceTimer);
        if (discoveryAbortController) {
            discoveryAbortController.abort();
            discoveryAbortController = null;
        }
        if (oauthCleanup) {
            oauthCleanup();
            oauthCleanup = null;
        }
    });

    async function discoverOAuthEndpoints() {
        // Cancel any in-flight discovery request
        if (discoveryAbortController) {
            discoveryAbortController.abort();
        }
        discoveryAbortController = new AbortController();
        const signal = discoveryAbortController.signal;

        oauthDiscoveryState = "discovering";
        try {
            const callbackUrl = `${window.location.origin}/api/oauth/mcp-callback`;
            const data = await botApiService.discoverMcpOAuthEndpoints(modalServerUrl.trim(), callbackUrl, signal);
            if (signal.aborted) return;
            if (data.discovered) {
                discoveryRegistrationStatus = (data.registrationStatus as "auto" | "manual") || null;
                oauthDiscoveryState = "discovered";
                // Auto-fill form fields if empty
                if (!modalOauthAuthorizeUrl && data.authorizeUrl) modalOauthAuthorizeUrl = data.authorizeUrl;
                if (!modalOauthTokenUrl && data.tokenUrl) modalOauthTokenUrl = data.tokenUrl;
                if (!modalOauthClientId && data.clientId) modalOauthClientId = data.clientId;
                if (!modalOauthClientSecret && data.clientSecret) modalOauthClientSecret = data.clientSecret;
                // Auto-fill scopes from discovery results (required by many providers)
                if (!modalOauthScopes && data.scopesSupported) modalOauthScopes = data.scopesSupported.join(" ");
            } else {
                if (!signal.aborted) oauthDiscoveryState = "not_found";
            }
        } catch {
            if (!signal.aborted) oauthDiscoveryState = "not_found";
        }
    }

    /** Each attempt has a window of its own: one name would hand the same window to two sign-ins started together */
    let oauthAttempts = 0;

    async function handleOAuthConnect(serverId: string) {
        oauthConnectingServerId = serverId;

        // Clean up any previous listener or focus handler before starting a new flow
        if (oauthCleanup) {
            oauthCleanup();
            oauthCleanup = null;
        }

        // Open a blank popup immediately before the async call, so the browser
        // still recognizes this as user-initiated and doesn't block the popup.
        // After startOAuth resolves, we navigate the placeholder to the authorize URL.
        const popup = window.open("", `oauth-popup-editor-${++oauthAttempts}`, "width=600,height=700");
        if (!popup) {
            console.error("[BotMcpServersEditor] Popup blocked");
            oauthConnectingServerId = null;
            return;
        }

        try {
            const redirectUrl = window.location.href.split("?")[0].split("#")[0];
            const callbackUrl = `${window.location.origin}/api/oauth/mcp-callback`;
            const authorizeUrl = await botApiService.startOAuth(botId, serverId, redirectUrl, callbackUrl);

            // Navigate the placeholder popup to the actual authorize URL.
            // eslint-disable-next-line require-atomic-updates
            popup.location.href = authorizeUrl;

            // Listen for postMessage from the OAuth popup callback page.
            // The callback page sends postMessage immediately (before its
            // 5-second countdown), so the main window updates right away.
            const messageHandler = (event: MessageEvent) => {
                if (event.origin !== window.location.origin) return;
                // Only what this attempt's own window says counts: another window's result does not settle it
                if (event.source !== popup) return;
                if (event.data?.type === "oauth-success") {
                    if (oauthCleanup) {
                        oauthCleanup();
                        oauthCleanup = null;
                    }
                    oauthConnectingServerId = null;
                    // Note: loadServers() is handled by the reactive $: block that
                    // watches oauthConnectingServerId transitions — don't call it here.
                } else if (event.data?.type === "oauth-failure") {
                    if (oauthCleanup) {
                        oauthCleanup();
                        oauthCleanup = null;
                    }
                    oauthConnectingServerId = null;
                }
            };

            window.addEventListener("message", messageHandler);

            // Focus event fallback: when the user returns focus to this window
            // and the popup is gone (closed manually before completing OAuth),
            // clean up the connecting state. This replaces the old 500ms
            // popup.closed polling which caused false-positives during
            // cross-origin navigation in multi-hop OAuth flows (e.g. Sentry).
            const onFocus = () => {
                try {
                    if (popup.closed) {
                        window.removeEventListener("focus", onFocus);
                        window.removeEventListener("message", messageHandler);
                        oauthConnectingServerId = null;
                    }
                } catch {
                    // Cross-origin — popup may be inaccessible during navigation
                }
            };
            window.addEventListener("focus", onFocus);

            oauthCleanup = () => {
                window.removeEventListener("message", messageHandler);
                window.removeEventListener("focus", onFocus);
            };
        } catch (error) {
            console.error("[BotMcpServersEditor] OAuth error:", error);
            oauthConnectingServerId = null;
            // Close the placeholder popup when startOAuth fails
            try {
                popup.close();
            } catch {
                // popup may already be closed
            }
        }
    }

    // ─── A sign-in the bot server found lost while answering (#1819) ─────────────────────

    /** When a connection stopped, in the viewer's own clock: the time today, the weekday within the week, the date for older ones. */
    function clock(iso: string): string {
        return toolSignInSince(iso, $locale);
    }

    // ─── An App with a pasted key: what is known of the key itself ───────────────────────

    /** The saved key is what gets sent: not when an extra header goes in its place, and then nothing here speaks of it */
    const pastedKey = (server: McpServer) =>
        (server.authType === "api-key" || server.authType === "bearer") && !server.headerStandsIn;

    /**
     * What is known of a pasted key, from the strongest and latest evidence: a real call beats a list that opens, as some
     * apps show their list to anyone. Null when nothing is known of the key itself.
     */
    function keyState(server: McpServer): "refused" | "working" | "unchecked" | null {
        if (server.signInLostAt) return "refused";
        // A test from before the key was last replaced says nothing about this one
        const tested = Date.parse(server.lastTestedAt ?? "") || 0;
        const result = (Date.parse(server.reconnectedAt ?? "") || 0) > tested ? null : server.lastTestResult;
        if (result && !result.success && tested >= (Date.parse(server.lastWorkedAt ?? "") || 0)) {
            return result.check === "refused" || result.status === 401 || result.status === 403 ? "refused" : null;
        }
        if (server.lastWorkedAt || result?.check === "accepted" || result?.check === "not-needed") return "working";
        return result?.success ? "unchecked" : null;
    }

    /** The line for a pasted key, or null when the server's other lines say it. */
    function keyLine(server: McpServer): string | null {
        if (!pastedKey(server)) return null;
        const text = $LL.mapEditor.edit.bots.page.tools;
        const state = keyState(server);
        const count = server.lastTestResult?.toolCount ?? 0;
        if (state === "refused") return text.keyRefused();
        if (state === "working") return count ? text.keyWorking({ count }) : text.keyWorkingNoList();
        return state === "unchecked" ? text.keyNotChecked() : null;
    }

    /**
     * What the bot server last saw when it really used the server, not only the last Test. Null when it saw nothing wrong.
     * `head` is the longer line on the server's own page.
     */
    /**
     * What was refused is an extra header, not a key or a sign-in: nothing else is sent to sign in, or one goes in the
     * key's place
     */
    function headerRefused(server: McpServer): boolean {
        if (server.headerStandsIn) return true;
        return server.authType === "none" && (server.hasHeaders ?? Object.keys(server.headers ?? {}).length > 0);
    }
    function liveLine(server: McpServer, head: boolean): string | null {
        const text = $LL.mapEditor.edit.bots.page.tools;
        if (server.signInLostAt && pastedKey(server)) {
            return head
                ? text.keyRefusedAt({ time: clock(server.signInLostAt) })
                : text.keyRefusedSince({ time: clock(server.signInLostAt) });
        }
        if (server.signInLostAt && headerRefused(server)) {
            return head
                ? text.extraHeaderRejectedAt({ time: clock(server.signInLostAt) })
                : text.extraHeaderRejectedSince({ time: clock(server.signInLostAt) });
        }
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
        if (server.reconnectedAt && head && !pastedKey(server) && getStatusDot(server) === "ok") {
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
    // Replace key, opened by hand on an App that is not marked as refused
    let replacingKeyId: string | null = null;

    function openReplaceKey(serverId: string) {
        newKey = "";
        keyError = "";
        replacingKeyId = serverId;
    }

    async function handleReconnect(server: McpServer) {
        if (reconnectingServerId !== null) return;
        reconnectingServerId = server.id;
        reconnectBlocked = false;
        const result = await reconnectBotServer(botId, server.id);
        /* eslint-disable require-atomic-updates */
        reconnectBlocked = result === "blocked";
        reconnectingServerId = null;
        /* eslint-enable require-atomic-updates */
        // The provider said yes: Orbit has the new sign-in and clears the mark. Read the page again, and check the tools.
        if (result === "done") {
            await loadServers();
            void handleTestConnection(server.id);
        }
    }

    async function handleSaveKey(server: McpServer) {
        const key = newKey.trim();
        if (!key || savingKey) return;
        savingKey = true;
        keyError = "";
        try {
            // Orbit tries the key before it saves it: a refused one leaves the old key in place
            const answer = await botApiService.replaceBotMcpServerKey(botId, server.id, key);
            if (!answer.saved) {
                const text = get(LL).mapEditor.edit.bots.page.tools;
                keyError =
                    answer.check === "refused" ? text.keyDidntWork({ server: server.name }) : text.couldntSaveKey();
                return;
            }
            // eslint-disable-next-line require-atomic-updates
            newKey = "";
            replacingKeyId = null;
            // Replacement already checked the key. Read the actions only if the App answered,
            // then show the saved check, even if reading the full list failed.
            testProblem = { ...testProblem, [server.id]: "" };
            testError = { ...testError, [server.id]: "" };
            if (answer.success) await refreshToolList(server.id);
            await loadServers();
        } catch (error) {
            console.error("[BotMcpServersEditor] Could not save the new key:", error);
            keyError = get(LL).mapEditor.edit.bots.page.tools.couldntSaveKey();
        } finally {
            // eslint-disable-next-line require-atomic-updates
            savingKey = false;
        }
    }

    /** Not signed in: whoever can do that is asked to. An App someone else lent is theirs to sign in */
    function notConnected(server: McpServer): string {
        if (server.borrowed) return $LL.mapEditor.edit.bots.page.tools.borrowedReconnect({ server: server.name });
        return `Needs you to connect ${server.name}`;
    }

    /** One line under a server's name: what it gives the bot, or why it doesn't. */
    function statusLine(server: McpServer): string {
        const live = liveLine(server, false);
        if (live) return live;
        const key = keyLine(server);
        if (key) return key;
        const result = server.lastTestResult;
        if (server.authType === "oauth" && !server.oauthConnected) return notConnected(server);
        if (!result) return $LL.mapEditor.edit.bots.page.tools.notTestedYet();
        if (!result.success) return testError[server.id] || result.error || $LL.mapEditor.edit.bots.page.tools.cannotConnect();
        const count = result.toolCount ?? 0;
        return `Can do ${count} thing${count !== 1 ? "s" : ""} · Connected`;
    }

    /** The first line on a server's own page: whether it is connected and how many tools it offers */
    function headLine(server: McpServer): string {
        const live = liveLine(server, true);
        if (live) return live;
        const key = keyLine(server);
        if (key) return key;
        const result = server.lastTestResult;
        if (server.authType === "oauth" && !server.oauthConnected) return notConnected(server);
        if (!result) return $LL.mapEditor.edit.bots.page.tools.notTestedYet();
        if (!result.success) return testError[server.id] || result.error || $LL.mapEditor.edit.bots.page.tools.cannotConnect();
        const count = result.toolCount ?? 0;
        return `Connected · it can do ${count} thing${count !== 1 ? "s" : ""}`;
    }

    function getStatusDot(server: McpServer): string {
        if (server.signInLostAt || server.noAnswerAt) return "failed";
        const key = pastedKey(server) ? keyState(server) : null;
        if (key) return key === "refused" ? "failed" : key === "working" ? "ok" : "untested";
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
            <PageButton on:click={loadServers}>Retry</PageButton>
        </div>
    {:else if onlyServerId}
        {#each servers.filter((one) => one.id === onlyServerId) as server (server.id)}
            <div class="mcp-body mcp-single" data-testid="bot-tools-server-head">
                <div class="mcp-state">
                    <i class="mcp-dot-inline {getStatusDot(server)}" />
                    <span
                        class:mcp-bad={getStatusDot(server) === "failed" && !liveLine(server, true)}
                        class:mcp-live={!!liveLine(server, true)}>{headLine(server)}</span
                    >
                </div>
                <div class="mcp-url" title={server.serverUrl}>{server.serverUrl}</div>
                {#if server.signInLostAt && !pastedKey(server)}
                    <!-- The bot server found the sign-in refused while answering -->
                    <p class="mcp-why">
                        <!-- A lent App is not edited from here, so it gets no "tap Edit server" -->
                        {server.borrowed
                            ? headerRefused(server)
                                ? $LL.mapEditor.edit.bots.page.tools.borrowedHeader({ server: server.name })
                                : $LL.mapEditor.edit.bots.page.tools.borrowedReconnect({ server: server.name })
                            : headerRefused(server) && !server.connectionId
                            ? $LL.mapEditor.edit.bots.page.tools.extraHeaderWhy({ server: server.name })
                            : $LL.mapEditor.edit.bots.page.tools.untilReconnected({
                                  bot: botName,
                                  server: server.name,
                              })}
                    </p>
                    {#if server.authType === "oauth" && !server.borrowed && !server.headerStandsIn}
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
                    {:else if !server.connectionId && !headerRefused(server)}
                        <span class="mcp-hint"
                            >{$LL.mapEditor.edit.bots.page.tools.asksForSignIn({ server: server.name })}</span
                        >
                    {/if}
                {/if}
                {#if pastedKey(server)}
                    {#if keyState(server) === "refused"}
                        <p class="mcp-why">
                            {$LL.mapEditor.edit.bots.page.tools.untilKeyReplaced({
                                bot: botName,
                                server: server.name,
                            })}
                        </p>
                    {:else if keyState(server) === "unchecked" && (!server.borrowed || server.lastTestResult?.check === "unchecked")}
                        <p class="mcp-why">
                            {server.lastTestResult?.check === "unchecked"
                                ? $LL.mapEditor.edit.bots.page.tools.keyCantTell({ bot: botName, server: server.name })
                                : $LL.mapEditor.edit.bots.page.tools.keyPressTest()}
                        </p>
                    {/if}
                    {#if keyState(server) === "refused" || replacingKeyId === server.id}
                        {#if server.connectionId}
                            <span class="mcp-hint"
                                >{server.borrowed
                                    ? $LL.mapEditor.edit.bots.page.tools.borrowedReconnect({ server: server.name })
                                    : $LL.mapEditor.edit.bots.page.tools.keyOnAppPage()}</span
                            >
                        {:else}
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
                                disabled={savingKey || testingServerId === server.id || !newKey.trim()}
                                on:click={() => handleSaveKey(server)}
                                >{savingKey
                                    ? $LL.mapEditor.edit.bots.page.tools.saving()
                                    : $LL.mapEditor.edit.bots.page.tools.saveAndCheck()}</PageButton
                            >
                            <span class="mcp-hint" role={keyError ? "alert" : undefined}
                                >{keyError || $LL.mapEditor.edit.bots.page.tools.replacesOldKey({ bot: botName })}</span
                            >
                        {/if}
                    {/if}
                {/if}
                {#if testProblem[server.id]}
                    <div class="mcp-m mcp-bad" role="alert" data-testid="bot-test-problem">
                        {testProblem[server.id]}
                    </div>
                {/if}
                <div class="mcp-actions">
                    {#if !server.borrowed && (server.authType !== "oauth" || server.oauthConnected)}
                        <button
                            type="button"
                            class="mcp-chip"
                            data-testid="bot-test-server"
                            on:click={() => handleTestConnection(server.id)}
                            disabled={savingKey || testingServerId === server.id}
                        >
                            {testingServerId === server.id
                                ? $LL.mapEditor.edit.bots.page.tools.testingServer()
                                : $LL.mapEditor.edit.bots.page.tools.testServer()}
                        </button>
                    {/if}
                    {#if server.authType === "oauth" && !server.oauthConnected && !server.signInLostAt && !server.borrowed}
                        <button
                            type="button"
                            class="mcp-chip mcp-good"
                            on:click={() => handleOAuthConnect(server.id)}
                            disabled={oauthConnectingServerId !== null}
                        >
                            {oauthConnectingServerId === server.id ? "Connecting..." : "Connect"}
                        </button>
                    {/if}
                    {#if pastedKey(server) && !server.connectionId && keyState(server) !== "refused" && replacingKeyId !== server.id}
                        <button
                            type="button"
                            class="mcp-chip"
                            data-testid="bot-replace-key"
                            on:click={() => openReplaceKey(server.id)}
                        >
                            {$LL.mapEditor.edit.bots.page.tools.replaceKey()}
                        </button>
                    {/if}
                    {#if !server.borrowed}
                        <button type="button" class="mcp-chip" on:click={() => openEditModal(server)}
                            >{$LL.mapEditor.edit.bots.page.tools.editServer()}</button
                        >
                    {/if}
                    {#if removingServerId === server.id}
                        <span class="mcp-m"
                            >{$LL.mapEditor.edit.bots.page.tools.confirmRemoveServer({ server: server.name })}</span
                        >
                        <button
                            type="button"
                            class="mcp-chip mcp-bad"
                            on:click={() => handleRemoveServer(server.id)}
                            disabled={removingLoading}
                        >
                            {$LL.mapEditor.edit.bots.page.tools.removeYes()}
                        </button>
                        <button type="button" class="mcp-chip" on:click={() => (removingServerId = null)}
                            >{$LL.mapEditor.edit.bots.page.tools.removeNo()}</button
                        >
                    {:else}
                        <button type="button" class="mcp-chip mcp-bad" on:click={() => (removingServerId = server.id)}>
                            {$LL.mapEditor.edit.bots.page.tools.removeServer()}
                        </button>
                    {/if}
                </div>
            </div>
        {/each}
    {:else if servers.length === 0}
        <div class="mcp-row">
            <span class="mcp-ico"><IconTool font-size="20" /></span>
            <div class="mcp-tx">
                <div class="mcp-t">No MCP servers yet</div>
                <div class="mcp-m mcp-wrap">Tools come from MCP servers: connect one</div>
            </div>
            <PageButton testId="bot-add-tool" on:click={openAddModal}><IconPlus font-size="16" />Add</PageButton>
        </div>
    {:else}
        <!-- The list's own heading carries Add, so it sits where the list starts rather than after it -->
        <div class="mcp-head">
            <span class="mcp-label">{$LL.mapEditor.edit.bots.page.tools.servers({ count: servers.length })}</span>
            <PageButton testId="bot-add-tool" on:click={openAddModal}><IconPlus font-size="16" />Add</PageButton>
        </div>
        <!-- One row per server: tapping it opens the server's own page, where its tools sit under four headings -->
        {#each servers as server (server.id)}
            {@const unchecked = server.notCheckedYet === true}
            {@const waiting = unchecked
                ? 0
                : toCheck($botToolsStore?.botId === botId ? $botToolsStore.tools[server.id]?.tools ?? [] : [])}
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
                    <span class="mcp-t">{server.name}</span>
                    <span
                        class="mcp-m"
                        class:mcp-bad={getStatusDot(server) === "failed" && !liveLine(server, false)}
                        class:mcp-live={!!liveLine(server, false)}
                        >{statusLine(server)}{#if unchecked}<span class="mcp-warn">
                                · {$LL.mapEditor.edit.bots.page.tools.notChecked()}</span
                            >{:else if waiting > 0}<span class="mcp-warn">
                                · {$LL.mapEditor.edit.bots.page.tools.toCheck({ count: waiting })}</span
                            >{/if}</span
                    >
                </span>
                <span class="mcp-chev"><IconChevronDown font-size="18" /></span>
            </button>
        {/each}
    {/if}
</div>

<!-- Add/Edit Modal -->
{#if showModal}
    <!-- svelte-ignore a11y-click-events-have-key-events -->
    <div
        role="presentation"
        data-mcp-modal
        class="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4"
        tabindex="-1"
        on:click={closeModal}
    >
        <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
        <div
            role="dialog"
            aria-modal="true"
            class="mcp-dialog u-surface max-w-lg w-full max-h-[90vh] overflow-y-auto p-6"
            on:click|stopPropagation
        >
            <h3 class="text-lg font-semibold text-white mb-4">
                {editingServer ? "Edit MCP Server" : "Add MCP Server"}
            </h3>

            <div class="space-y-4">
                <!-- Server Name -->
                <div>
                    <label for="mcp-server-name" class="block text-sm text-white/80 mb-1.5 font-medium">
                        Server Name
                    </label>
                    <input
                        id="mcp-server-name"
                        type="text"
                        class="w-full px-3 py-2 mcp-input"
                        bind:value={modalName}
                        placeholder="My MCP Server"
                    />
                </div>

                <!-- Server URL -->
                <div>
                    <label for="mcp-server-url" class="block text-sm text-white/80 mb-1.5 font-medium">
                        Server URL
                    </label>
                    <input
                        id="mcp-server-url"
                        type="text"
                        class="w-full px-3 py-2 mcp-input"
                        bind:value={modalServerUrl}
                        placeholder="http://localhost:3001/mcp"
                    />
                </div>

                <!-- Auth Type -->
                <div>
                    <label for="mcp-auth-type" class="block text-sm text-white/80 mb-1.5 font-medium">
                        Auth Type
                    </label>
                    <select
                        id="mcp-auth-type"
                        class="w-full px-3 py-2 mcp-input"
                        bind:value={modalAuthType}
                        style="color: white; background-color: rgba(255, 255, 255, 0.05);"
                    >
                        <option value="none" style="background-color: rgba(0, 0, 0, 0.8); color: white;">None</option>
                        <option value="bearer" style="background-color: rgba(0, 0, 0, 0.8); color: white;"
                            >Bearer Token</option
                        >
                        <option value="api-key" style="background-color: rgba(0, 0, 0, 0.8); color: white;"
                            >API Key</option
                        >
                        <option value="oauth" style="background-color: rgba(0, 0, 0, 0.8); color: white;"
                            >OAuth (Connect)</option
                        >
                    </select>
                </div>

                <!-- Auth Value (shown when authType !== 'none' and !== 'oauth') -->
                {#if modalAuthType !== "none" && modalAuthType !== "oauth"}
                    <div>
                        <label for="mcp-auth-config" class="block text-sm text-white/80 mb-1.5 font-medium">
                            {modalAuthType === "bearer" ? "Bearer Token" : "API Key Value"}
                        </label>
                        <input
                            id="mcp-auth-config"
                            type="password"
                            class="w-full px-3 py-2 mcp-input"
                            bind:value={modalAuthConfig}
                            placeholder={editingServer
                                ? "Leave empty to keep existing"
                                : modalAuthType === "bearer"
                                ? "Enter bearer token..."
                                : "Enter API key..."}
                        />
                        {#if editingServer}
                            <p class="text-xs text-white/40 mt-1">
                                Token hidden for security. Leave blank to keep the current value.
                            </p>
                        {/if}
                    </div>
                {/if}

                <!-- OAuth provider config -->
                {#if modalAuthType === "oauth"}
                    {#if editingExistingOauth}
                        <div class="flex items-center gap-2 text-sm text-green-400 py-1">
                            <span class="inline-block h-2 w-2 rounded-full bg-green-400" />
                            OAuth configured
                        </div>
                    {:else if oauthDiscoveryState === "discovering"}
                        <div class="flex items-center gap-2 text-sm text-white/60 py-2">
                            <span
                                class="inline-block w-4 h-4 border-2 border-white/40 border-t-transparent rounded-full animate-spin"
                            />
                            Discovering OAuth endpoints...
                        </div>
                    {/if}

                    {#if oauthDiscoveryState === "discovered" && discoveryRegistrationStatus === "auto"}
                        <div class="flex items-center gap-2 text-sm text-green-400 py-1">
                            <span class="inline-block h-2 w-2 rounded-full bg-green-400" />
                            Auto-configured
                            <span class="text-white/40">— OAuth and credentials auto-discovered</span>
                        </div>
                        <div>
                            <label for="mcp-oauth-scopes" class="block text-sm text-white/80 mb-1.5 font-medium">
                                Scopes (space-separated)
                            </label>
                            <input
                                id="mcp-oauth-scopes"
                                type="text"
                                class="w-full px-3 py-2 mcp-input"
                                placeholder="read write"
                                bind:value={modalOauthScopes}
                            />
                        </div>
                    {/if}

                    {#if oauthDiscoveryState === "discovered" && discoveryRegistrationStatus === "manual"}
                        <div class="flex items-center gap-2 text-sm text-green-400 py-1">
                            <span class="inline-block h-2 w-2 rounded-full bg-green-400" />
                            Endpoints discovered
                            <span class="text-white/40">— provide client credentials from your provider</span>
                        </div>
                        <div>
                            <label for="mcp-oauth-client-id" class="block text-sm text-white/80 mb-1.5 font-medium">
                                Client ID
                            </label>
                            <input
                                id="mcp-oauth-client-id"
                                type="text"
                                class="w-full px-3 py-2 mcp-input"
                                placeholder="OAuth client ID from the provider"
                                bind:value={modalOauthClientId}
                            />
                        </div>
                        <div>
                            <label for="mcp-oauth-client-secret" class="block text-sm text-white/80 mb-1.5 font-medium">
                                Client Secret
                            </label>
                            <input
                                id="mcp-oauth-client-secret"
                                type="password"
                                class="w-full px-3 py-2 mcp-input"
                                placeholder="OAuth client secret"
                                bind:value={modalOauthClientSecret}
                            />
                        </div>
                        <div>
                            <label for="mcp-oauth-scopes" class="block text-sm text-white/80 mb-1.5 font-medium">
                                Scopes (space-separated)
                            </label>
                            <input
                                id="mcp-oauth-scopes"
                                type="text"
                                class="w-full px-3 py-2 mcp-input"
                                placeholder="read write"
                                bind:value={modalOauthScopes}
                            />
                        </div>
                    {/if}

                    {#if oauthDiscoveryState === "not_found"}
                        <p class="text-sm text-white/60 py-1">
                            Could not auto-discover OAuth endpoints. Enter the details from your provider manually.
                        </p>
                        <div>
                            <label for="mcp-oauth-authorize-url" class="block text-sm text-white/80 mb-1.5 font-medium">
                                Authorize URL
                            </label>
                            <input
                                id="mcp-oauth-authorize-url"
                                type="text"
                                class="w-full px-3 py-2 mcp-input"
                                placeholder="https://app.provider.com/oauth/authorize"
                                bind:value={modalOauthAuthorizeUrl}
                            />
                        </div>
                        <div>
                            <label for="mcp-oauth-token-url" class="block text-sm text-white/80 mb-1.5 font-medium">
                                Token URL
                            </label>
                            <input
                                id="mcp-oauth-token-url"
                                type="text"
                                class="w-full px-3 py-2 mcp-input"
                                placeholder="https://app.provider.com/oauth/token"
                                bind:value={modalOauthTokenUrl}
                            />
                        </div>
                        <div>
                            <label for="mcp-oauth-client-id" class="block text-sm text-white/80 mb-1.5 font-medium">
                                Client ID
                            </label>
                            <input
                                id="mcp-oauth-client-id"
                                type="text"
                                class="w-full px-3 py-2 mcp-input"
                                placeholder="OAuth client ID from the provider"
                                bind:value={modalOauthClientId}
                            />
                        </div>
                        <div>
                            <label for="mcp-oauth-client-secret" class="block text-sm text-white/80 mb-1.5 font-medium">
                                Client Secret
                            </label>
                            <input
                                id="mcp-oauth-client-secret"
                                type="password"
                                class="w-full px-3 py-2 mcp-input"
                                placeholder="OAuth client secret"
                                bind:value={modalOauthClientSecret}
                            />
                        </div>
                        <div>
                            <label for="mcp-oauth-scopes" class="block text-sm text-white/80 mb-1.5 font-medium">
                                Scopes (space-separated)
                            </label>
                            <input
                                id="mcp-oauth-scopes"
                                type="text"
                                class="w-full px-3 py-2 mcp-input"
                                placeholder="read write"
                                bind:value={modalOauthScopes}
                            />
                        </div>
                    {/if}
                {/if}

                <!-- Extra Headers -->
                <div>
                    <div class="block text-sm text-white/80 mb-1.5 font-medium">Extra Headers</div>
                    {#each modalHeaders as header, i (i)}
                        <div class="grid grid-cols-[1fr_1fr_auto] gap-2 mb-2">
                            <input
                                type="text"
                                class="min-w-0 px-3 py-2 mcp-input"
                                bind:value={modalHeaders[i].key}
                                placeholder="Header name"
                            />
                            <input
                                type="password"
                                class="min-w-0 px-3 py-2 mcp-input"
                                bind:value={modalHeaders[i].value}
                                placeholder="Value"
                            />
                            <button
                                class="mcp-chip mcp-bad"
                                on:click={() => {
                                    modalHeaders = modalHeaders.filter((_, idx) => idx !== i);
                                }}
                            >
                                ×
                            </button>
                        </div>
                    {/each}
                    <button
                        class="mcp-chip mt-1"
                        on:click={() => {
                            modalHeaders = [...modalHeaders, { key: "", value: "" }];
                        }}
                    >
                        + Add Header
                    </button>
                </div>
            </div>

            <!-- Error -->
            {#if modalError}
                <div class="mt-4 p-3 border border-red-500/50 rounded bg-red-500/10 text-red-400 text-sm">
                    {modalError}
                </div>
            {/if}

            <!-- Actions -->
            <div class="flex items-center justify-end gap-3 mt-6">
                <button class="mcp-pill mcp-pill-q" on:click={closeModal}> Cancel </button>
                <button
                    class="mcp-pill u-cta disabled:opacity-50 disabled:cursor-not-allowed"
                    on:click={handleSaveServer}
                    disabled={modalLoading}
                >
                    {#if modalLoading}
                        Saving...
                    {:else}
                        {editingServer ? "Update Server" : "Add Server"}
                    {/if}
                </button>
            </div>
        </div>
    </div>
{/if}

<style>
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
    .mcp-warn {
        color: #fbbf24;
    }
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
    .mcp-single .mcp-actions {
        gap: 8px;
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
    .mcp-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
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
    .mcp-chip:focus-visible,
    .mcp-pill:focus-visible {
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
    .mcp-dialog {
        border-radius: 24px;
        color: #fff;
    }
    .mcp-dialog :global(.mcp-input) {
        border: 0;
        border-radius: 12px;
        background: rgba(0, 0, 0, 0.25);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.18);
        color: #fff;
        outline: none;
    }
    .mcp-dialog :global(.mcp-input::placeholder) {
        color: rgba(244, 242, 250, 0.42);
    }
    .mcp-dialog :global(.mcp-input:focus-visible) {
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.6);
    }
    .mcp-dialog :global(.mcp-input option) {
        background: #14121e;
    }
    .mcp-pill {
        height: 40px;
        padding: 0 18px;
        border: 0;
        border-radius: 999px;
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
    }
    .mcp-pill-q {
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
    }
    @media (hover: hover) {
        .mcp-pill-q:hover {
            background: rgba(255, 255, 255, 0.14);
        }
    }
</style>
