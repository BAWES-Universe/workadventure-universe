<script lang="ts">
    import { onMount, onDestroy } from "svelte";
    import { get } from "svelte/store";
    import LL from "../../../i18n/i18n-svelte";
    import type { TranslationFunctions } from "../../../i18n/i18n-types";
    import {
        editPanelBackStore,
        editPillStore,
        editPlacingBarStore,
        type EditPillOverride,
        type PlacingBar,
    } from "../../Stores/EditModeStore";
    import { mapEditorVisibilityStore } from "../../Stores/MapEditorStore";
    import { mobileLayoutStore } from "../../Stores/MobileLayoutStore";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import BotList from "./components/BotList.svelte";
    import BotDetailView from "./components/BotDetailView.svelte";
    import NewBotView from "./components/NewBotView.svelte";
    import type { BotData } from "./types";
    import type { UsageScreen } from "./usageModel";
    import type { ToolsScreen } from "./toolsModel";
    import { botToolsStore, type BotToolsState } from "./stores/BotToolsStore";
    import { botUsageStore, type BotUsageState } from "./stores/BotUsageStore";
    import {
        botEditorModeStore,
        selectedBotStore,
        botPreviewsStore,
        botsLoadedForRoomIdStore,
        botsLoadingStore,
        placingBotStore,
        roomChangeTriggerStore,
        upsertBot,
        removeBot,
        selectBot,
        startPlacingBot,
        cancelPlacement,
        onBrickPlaced,
        loadBotPreviews,
        queueBotSave,
        redoRouteChange,
        routeRedoCountStore,
        routeUndoCountStore,
        stopWaypointEditing,
        undoRouteChange,
        type BotEditorMode,
    } from "./stores/BotEditorStore";
    import { routeStops } from "./behaviorModel";
    import { refusalPutsPickBack, restoreBaseline, withoutRefused } from "./visionModel";
    import { newBotRef } from "./mindModel";
    import { aiModelPlan } from "./modelPickerModel";
    import { botDataFromSave } from "./savedBotModel";
    import { botPermissionsStore } from "./stores/BotPermissionsStore";
    import { botTelemetryNoticeStore, botTelemetryStore } from "./stores/BotTelemetryStore";
    import { ruleName } from "./accessModel";
    import { getBotEditorTool } from "./phaser/BotEditorTool";
    import { botApiService } from "./services/BotApiService";
    import { placeBrickHere } from "./stores/RoomBricksStore";
    import { IconMapPin } from "@wa-icons";

    let detailView: BotDetailView | undefined;
    let botEditorTool = getBotEditorTool();
    let isLoading = false;
    let error: string | null = null;
    // A new bot was made but its bot chat telemetry "off" was not saved: said until the person sets it, dismisses it or
    // moves to another bot (kept in botTelemetryNoticeStore, so it outlives the editor)
    $: if (
        $botTelemetryNoticeStore &&
        $botTelemetryStore?.botId === $botTelemetryNoticeStore.botId &&
        $botTelemetryStore.data?.on === false
    ) {
        botTelemetryNoticeStore.set(null);
    }

    // Subscribe to stores
    let currentMode: BotEditorMode = "list";
    let selectedBot: BotData | null = null;
    let bots: BotData[] = [];

    const unsubscribeMode = botEditorModeStore.subscribe((mode) => {
        currentMode = mode;
    });

    // Debounced auto-save. Behavior config (position, radius...) and AI config are saved separately, so a change to one
    // doesn't cancel the other's pending save
    type SaveKind = "config" | "ai";
    const pendingSaves = new Map<SaveKind, { timeout: ReturnType<typeof setTimeout>; save: () => void }>();
    let lastSavedBotConfig: string | null = null;
    /**
     * What Orbit last accepted of each bot's behavior config, by bot, kept whichever bot the page shows now: a save that finishes
     * after the page left its bot still counts, so a refused one is put back to what Orbit really holds. `lastSavedBotConfig`
     * is the page's own record, which is reset when a bot is shown.
     */
    const acceptedBotConfig = new Map<string, string>();
    let lastSavedAIConfig: string | null = null;
    // Counts the bots shown (back to the list counts too), so a save can tell the page's record above was reset since
    let shownBotCount = 0;
    /** The key and the model on it the bot is saved with, to send a model only when it changed */
    let lastSavedAi: { ref?: string | null; model?: string | null } = {};

    /** What the "ai" save sends besides the behavior: the bot's mind, chat instructions, Patience, reply limits and description */
    function aiConfigOf(bot: BotData): string {
        return JSON.stringify({
            aiProviderRef: bot.aiProviderRef,
            aiModel: bot.aiModel ?? null,
            chatInstructions: bot.chatInstructions,
            toolTimeoutSeconds: bot.toolTimeoutSeconds ?? null,
            maxReplyTokens: bot.maxReplyTokens ?? null,
            maxSteps: bot.maxSteps ?? null,
            description: bot.description ?? "",
        });
    }

    /** The provider in a saved AI config (see aiConfigOf); undefined when the bot had none, null when nothing is saved yet */
    function savedProviderRef(savedAIConfig: string | null): string | undefined | null {
        if (savedAIConfig === null) return null;
        try {
            return (JSON.parse(savedAIConfig) as { aiProviderRef?: string }).aiProviderRef;
        } catch {
            return null;
        }
    }

    /** Whether the banner shows a save Orbit refused, so the next save that goes through clears it */
    let refusedSave = false;

    /** Debounce a save (wait 1 second after the last change), replacing the pending save of the same kind */
    function scheduleSave(kind: SaveKind, save: () => void): void {
        const pending = pendingSaves.get(kind);
        if (pending) {
            clearTimeout(pending.timeout);
        }
        const timeout = setTimeout(() => {
            pendingSaves.delete(kind);
            save();
        }, 1000);
        pendingSaves.set(kind, { timeout, save });
    }

    /** Drop the pending save of this kind: the page is back to what is saved, so the edit it would send is undone */
    function cancelSave(kind: SaveKind): void {
        const pending = pendingSaves.get(kind);
        if (pending) {
            clearTimeout(pending.timeout);
            pendingSaves.delete(kind);
        }
    }

    /** Send the pending saves now rather than dropping them */
    function flushSaves(): void {
        for (const { timeout, save } of pendingSaves.values()) {
            clearTimeout(timeout);
            save();
        }
        pendingSaves.clear();
    }

    const unsubscribeSelectedBot = selectedBotStore.subscribe((bot) => {
        if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
            console.log(
                "[BotEditor] selectedBotStore subscription fired, bot:",
                bot?.id,
                "chatInstructions:",
                bot?.chatInstructions?.substring(0, 50)
            );
        }
        const previousBot = selectedBot;
        selectedBot = bot || null;
        // Picking a different bot (the list and the map both end up here) ends a note about another one
        const notice = get(botTelemetryNoticeStore);
        if (notice && bot && bot.id !== notice.botId) botTelemetryNoticeStore.set(null);

        // Leaving a bot (another bot, or back to the list) sends its waiting saves now. Left waiting, coming back to it
        // within the second would take its edit as already saved and drop it, or a save would cross into another bot.
        if (previousBot?.id !== bot?.id) {
            shownBotCount++;
            if (previousBot) flushSaves();
        }

        // Initialize lastSaved values when bot first selected or changes
        if (bot && (!previousBot || previousBot.id !== bot.id)) {
            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.log("[BotEditor] Bot changed or first selected, initializing lastSaved values");
            }
            lastSavedBotConfig = JSON.stringify(bot.behaviorConfig);
            // Only the first time this bot is shown: coming back to it, what Orbit accepted is already known
            if (bot.id && !acceptedBotConfig.has(bot.id)) acceptedBotConfig.set(bot.id, lastSavedBotConfig);
            lastSavedAIConfig = aiConfigOf(bot);
            lastSavedAi = { ref: bot.aiProviderRef, model: bot.aiModel };
            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.log("[BotEditor] Initialized lastSavedAIConfig:", lastSavedAIConfig.substring(0, 100));
            }
        }

        // Check if only name changed (name changes are handled separately in BotDetailView)
        const isOnlyNameChange =
            bot &&
            previousBot &&
            previousBot.id === bot.id &&
            previousBot.name !== bot.name &&
            JSON.stringify(previousBot.behaviorConfig) === JSON.stringify(bot.behaviorConfig) &&
            aiConfigOf(previousBot) === aiConfigOf(bot);

        // Auto-save when bot's config changes (position, radius, etc.) - debounced
        // Skip if only name changed (handled separately)
        if (bot && botApiService.isInitialized() && !isOnlyNameChange) {
            const currentConfig = JSON.stringify(bot.behaviorConfig);
            const currentAIConfig = aiConfigOf(bot);

            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.log("[BotEditor] Comparing AI configs:", {
                    current: currentAIConfig.substring(0, 100),
                    lastSaved: lastSavedAIConfig?.substring(0, 100),
                    areEqual: currentAIConfig === lastSavedAIConfig,
                });
            }

            // Only save if config actually changed
            if (currentConfig !== lastSavedBotConfig) {
                // What is saved for this bot, if its save runs after the page left it
                const savedConfigOnSchedule = lastSavedBotConfig;
                const shownBotCountOnScheduleForConfig = shownBotCount;
                scheduleSave("config", () => {
                    void (async () => {
                        try {
                            // Extract behaviorType from behaviorConfig if present, or use top-level
                            const behaviorType = bot.behaviorType || bot.behaviorConfig?.behaviorType || "idle";

                            await queueBotSave(bot.id, () =>
                                botApiService.updateBot(bot.id, {
                                    behaviorType, // Include behaviorType explicitly to ensure it's saved
                                    behaviorConfig: bot.behaviorConfig,
                                })
                            );
                            // Orbit holds it now, whichever bot the page shows
                            acceptedBotConfig.set(bot.id, currentConfig);
                            // Only while the page still shows this bot: the record is the shown bot's
                            if (selectedBot?.id === bot.id) lastSavedBotConfig = currentConfig;
                            if (refusedSave) {
                                refusedSave = false;
                                error = null;
                            }
                        } catch (e) {
                            console.error("[BotEditor] Failed to auto-save bot:", e);

                            // Orbit refused the save and said why (the Vision pick can't be used): say so, and put the pick back to
                            // what is really saved, so the refused one isn't sent again with every later save, such as moving the
                            // bot. Only while the page still shows the refused pick: one made since has its own save coming.
                            if ((e as Error & { status?: number })?.status === 400) {
                                error = (e as Error).message;
                                refusedSave = true;
                                const currentBot = get(botPreviewsStore).get(bot.id);
                                // What Orbit last accepted for this bot, even from a save that finished after the page left it
                                const saved = restoreBaseline(
                                    acceptedBotConfig.get(bot.id),
                                    lastSavedBotConfig,
                                    savedConfigOnSchedule,
                                    shownBotCount === shownBotCountOnScheduleForConfig
                                );
                                // A refusal can only be about the Vision pick when this save carried one that is not what was saved:
                                // a refusal about anything else (a position, a route) leaves the pick as it is
                                if (
                                    currentBot &&
                                    refusalPutsPickBack(
                                        bot.behaviorConfig?.vision,
                                        currentBot.behaviorConfig?.vision,
                                        saved
                                    )
                                ) {
                                    const reverted = withoutRefused(currentBot, "config", saved);
                                    // Only when something was really put back: a refusal about something else changes nothing here,
                                    // so it can't set off a save that is refused again, and again
                                    if (JSON.stringify(reverted) !== JSON.stringify(currentBot)) upsertBot(reverted);
                                }
                                return;
                            }

                            // Check if it's an authentication error - show error for auth issues
                            const isAuthError = (e as Error & { isAuthError?: boolean })?.isAuthError === true;
                            if (isAuthError) {
                                error = (e as Error).message;
                                // Clear error after 5 seconds
                                setTimeout(() => {
                                    error = null;
                                }, 5000);
                            }
                            // For other errors, just log (don't show for auto-saves)
                        }
                    })();
                });
            } else {
                cancelSave("config");
            }

            // Auto-save when AI config changes (provider, instructions) - debounced
            if (currentAIConfig !== lastSavedAIConfig) {
                if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                    console.log("[BotEditor] AI config changed, triggering auto-save:", {
                        chatInstructions: bot.chatInstructions?.substring(0, 50),
                        aiProviderRef: bot.aiProviderRef,
                    });
                }
                // What is saved for this bot, if its save runs after the page left it: the page's record is then
                // another bot's, or this bot's reset to what it showed on coming back (edits not saved yet)
                const savedAIOnSchedule = lastSavedAIConfig;
                const savedAiOnSchedule = lastSavedAi;
                const shownBotCountOnSchedule = shownBotCount;
                const pageRecordIsThisBots = () => shownBotCount === shownBotCountOnSchedule;
                const savedAIConfig = () => (pageRecordIsThisBots() ? lastSavedAIConfig : savedAIOnSchedule);
                scheduleSave("ai", () => {
                    void (async () => {
                        // The provider (and its model) saved when the request went out: what a refusal puts back
                        let savedRefWhenSent: string | undefined | null = null;
                        let savedAiWhenSent: { ref?: string | null; model?: string | null } = {};
                        try {
                            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                                console.log("[BotEditor] Sending AI config update to API:", {
                                    botId: bot.id,
                                    chatInstructions: bot.chatInstructions?.substring(0, 50),
                                });
                            }
                            // Include behaviorType to ensure it's saved when AI config changes. The save is queued
                            // behind this bot's other saves, and reads the type when it runs rather than from this
                            // snapshot: the behavior may have been switched in the meantime, and a stale type would
                            // switch it back.
                            await queueBotSave(bot.id, () => {
                                // The provider is sent only when it was changed here, against what the saves before
                                // this one stored. Sent with every save, a page left open would put back a provider
                                // Orbit has since moved the bot off (a key that was pulled).
                                const savedRef = savedProviderRef(savedAIConfig());
                                savedRefWhenSent = savedRef;
                                savedAiWhenSent = pageRecordIsThisBots() ? lastSavedAi : savedAiOnSchedule;
                                const providerChanged = savedRef === null || bot.aiProviderRef !== savedRef;
                                const currentBot = get(botPreviewsStore).get(bot.id) ?? bot;
                                const behaviorType =
                                    currentBot.behaviorType || currentBot.behaviorConfig?.behaviorType || "idle";
                                return botApiService.updateBot(bot.id, {
                                    behaviorType, // Include behaviorType explicitly to ensure it's saved
                                    ...(providerChanged ? { aiProviderRef: bot.aiProviderRef } : {}),
                                    chatInstructions: bot.chatInstructions,
                                    toolTimeoutSeconds: bot.toolTimeoutSeconds ?? null,
                                    maxReplyTokens: bot.maxReplyTokens ?? null,
                                    maxSteps: bot.maxSteps ?? null,
                                    description: bot.description ?? "",
                                });
                            });
                            // The bot's own model on its key goes to Orbit, once the key it is on is saved (Orbit puts a bot
                            // that changes key back on the key's check model), and only when it changed
                            const modelPlan = aiModelPlan(
                                { ref: bot.aiProviderRef, model: bot.aiModel },
                                pageRecordIsThisBots() ? lastSavedAi : savedAiOnSchedule
                            );
                            if (pageRecordIsThisBots()) lastSavedAi = { ref: bot.aiProviderRef, model: modelPlan.base };
                            if (modelPlan.send) {
                                const model = modelPlan.send;
                                await queueBotSave(bot.id, () => botApiService.saveBotModel(bot.id, model));
                                // eslint-disable-next-line require-atomic-updates
                                if (pageRecordIsThisBots()) lastSavedAi = { ref: bot.aiProviderRef, model };
                            }
                            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                                console.log("[BotEditor] AI config update successful");
                            }
                            if (selectedBot?.id === bot.id) lastSavedAIConfig = currentAIConfig;
                            if (refusedSave) {
                                refusedSave = false;
                                error = null;
                            }
                        } catch (e) {
                            console.error("[BotEditor] Failed to auto-save bot AI config:", e);

                            // Orbit refused the save and said why (a key that isn't theirs, or isn't lent here): say so,
                            // and put the provider back to the one that is really saved, so the page doesn't show a move that didn't happen.
                            // Only while the page still shows the refused one: a provider picked since has its own save coming.
                            if ((e as Error & { status?: number })?.status === 400) {
                                error = (e as Error).message;
                                refusedSave = true;
                                const savedRef = savedRefWhenSent;
                                const currentBot = get(botPreviewsStore).get(bot.id);
                                if (
                                    savedRef !== null &&
                                    currentBot &&
                                    currentBot.aiProviderRef === bot.aiProviderRef &&
                                    currentBot.aiProviderRef !== savedRef
                                ) {
                                    // The model goes back too: the refused key's model kept on the saved key is an edit
                                    // nobody made, and would be saved next
                                    const savedModel =
                                        (savedAiWhenSent.ref ?? null) === (savedRef ?? null)
                                            ? savedAiWhenSent.model ?? null
                                            : null;
                                    upsertBot({ ...currentBot, aiProviderRef: savedRef, aiModel: savedModel });
                                }
                                return;
                            }

                            // Check if it's an authentication error - show error for auth issues
                            const isAuthError = (e as Error & { isAuthError?: boolean })?.isAuthError === true;
                            if (isAuthError) {
                                error = (e as Error).message;
                                // Clear error after 5 seconds
                                setTimeout(() => {
                                    error = null;
                                }, 5000);
                            }
                            // For other errors, just log (don't show for auto-saves)
                        }
                    })();
                });
            } else {
                // Changed and changed back within the debounce (a provider picked, then the saved one again)
                cancelSave("ai");
            }
        } else if (!bot) {
            // Reset when no bot selected. A rename keeps them: it saves nothing here, and the provider check
            // above needs what was saved.
            lastSavedBotConfig = null;
            lastSavedAIConfig = null;
            lastSavedAi = {};
        }
    });

    const unsubscribeBots = botPreviewsStore.subscribe((botsMap) => {
        // Convert Map to array and deduplicate by id to prevent any duplicates
        const botsArray = Array.from(botsMap.values());

        // Check for duplicates in the Map (shouldn't happen, but debug)
        if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
            const idCounts = new Map<string, number>();
            for (const bot of botsArray) {
                idCounts.set(bot.id, (idCounts.get(bot.id) || 0) + 1);
            }
            for (const [id, count] of idCounts.entries()) {
                if (count > 1) {
                    console.warn(`[BotEditor] Duplicate bot ID detected in Map: ${id} (${count} times)`);
                }
            }
        }

        // Deduplicate by id (shouldn't be necessary since Map keys are unique, but safety check)
        const uniqueBots = new Map<string, BotData>();
        for (const bot of botsArray) {
            if (bot.id) {
                // Always use the latest bot if there are duplicates (last one wins)
                uniqueBots.set(bot.id, bot);
            }
        }
        bots = Array.from(uniqueBots.values());
    });

    let previousPlacingBot: BotData | undefined = undefined;
    const unsubscribePlacing = placingBotStore.subscribe((bot) => {
        // Capture the previous bot before updating
        const capturedPreviousBot = previousPlacingBot;
        previousPlacingBot = bot;

        // Placement ended without the bot being picked (cancelled by the button or Escape): the bot exists in Orbit
        // with telemetry still on, so it is listed and its note stays, instead of the person's "off" going unsaid
        if (
            capturedPreviousBot &&
            !bot &&
            get(botTelemetryNoticeStore)?.botId === capturedPreviousBot.id &&
            get(selectedBotStore)?.id !== capturedPreviousBot.id
        ) {
            upsertBot(capturedPreviousBot);
        }

        // If placement was just completed (bot went from defined to undefined)
        if (capturedPreviousBot && !bot && botApiService.isInitialized()) {
            // Find the bot that was just placed
            const placedBot = get(selectedBotStore);
            // A Brick's spot goes to its home by its own path (onBrickPlaced): nothing of it is saved as a room bot's behavior
            if (placedBot && placedBot.id === capturedPreviousBot.id && !capturedPreviousBot.brickHome) {
                // Save the position to API (fire and forget)
                void (async () => {
                    try {
                        await botApiService.updateBot(placedBot.id, {
                            behaviorConfig: placedBot.behaviorConfig,
                        });
                    } catch (e) {
                        console.error("[BotEditor] Failed to save bot position after placement:", e);
                        error = e instanceof Error ? e.message : "Failed to save bot position";
                    }
                })();
            }
        }
    });

    // Subscribe to room changes and reload bots when room changes
    let roomChangeUnsubscribe: (() => void) | null = null;
    // Svelte doesn't cancel onMount's continuation when the component is destroyed mid-load
    let destroyed = false;

    onMount(async () => {
        // Activate the Phaser tool first
        botEditorTool.activate();

        // Load bots from API (tool will create previews via store subscription).
        // Reopening the editor in the same room keeps the current list on screen while it refreshes.
        const loadedRoomId = get(botsLoadedForRoomIdStore);
        const sameRoom = loadedRoomId !== null && loadedRoomId === botApiService.getRoomId();
        // A note kept from another room points at a bot that is not here
        if (!sameRoom) botTelemetryNoticeStore.set(null);
        await loadBots({ keepCurrent: sameRoom });

        // The editor was closed while loading: don't reactivate the tool or leave a subscription nothing removes
        if (destroyed) {
            return;
        }

        // Ensure tool is still active after loading (in case scene wasn't ready initially)
        if (!botEditorTool.getIsActive()) {
            botEditorTool.activate();
        }

        // Subscribe to room changes - reload bots when room changes
        // Skip the first emission (initial value) - we already loaded bots above
        let isFirstEmission = true;
        roomChangeUnsubscribe = roomChangeTriggerStore.subscribe((triggerValue) => {
            if (isFirstEmission) {
                isFirstEmission = false;
                return; // Skip initial value
            }
            // Room changed - reload bots for the new room
            botTelemetryNoticeStore.set(null);
            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.log(`[BotEditor] Room change detected (trigger: ${triggerValue}), reloading bots...`);
            }
            void loadBots();
        });
    });

    async function loadBots({ keepCurrent = false }: { keepCurrent?: boolean } = {}) {
        if (!botApiService.isInitialized()) {
            console.warn("[BotEditor] API service not initialized");
            return;
        }

        isLoading = true;
        error = null;
        botsLoadingStore.update((count) => count + 1);

        if (!keepCurrent) {
            // Clear bot store immediately to prevent showing old bots from previous room
            botPreviewsStore.set(new Map());
            botsLoadedForRoomIdStore.set(null);
        }
        selectedBotStore.set(undefined);
        // Reset mode to list when (re)loading bots (e.g., when navigating to different map)
        botEditorModeStore.set("list");

        const roomId = botApiService.getRoomId();
        try {
            const loadedBots = await botApiService.listBots();
            // Update store with loaded bots
            loadBotPreviews(loadedBots);
            botsLoadedForRoomIdStore.set(roomId);
        } catch (e) {
            console.error("[BotEditor] Failed to load bots:", e);
            error = e instanceof Error ? e.message : "Failed to load bots";
            // The list shown may be stale now, so the next open reloads it from scratch
            botsLoadedForRoomIdStore.set(null);
        } finally {
            isLoading = false;
            botsLoadingStore.update((count) => Math.max(0, count - 1));
        }
    }

    onDestroy(() => {
        destroyed = true;

        // Leaving the editor (the Done at the top, another tool) in the middle of a route ends it as the route's own
        // Done does, so a changed route starts again from stop 1 there too
        if (get(botEditorModeStore) === "waypoint-edit") {
            stopWaypointEditing();
        }

        // Unsubscribe from room changes
        if (roomChangeUnsubscribe) {
            roomChangeUnsubscribe();
            roomChangeUnsubscribe = null;
        }

        // Run pending saves now rather than dropping them: closing the editor right after an edit lost it. The
        // detail view's own debounced edits go first, while this component still listens for them (a parent's
        // onDestroy runs before its children's).
        detailView?.flushPendingSaves();
        flushSaves();

        // Deactivate the Phaser tool
        botEditorTool.deactivate();

        // Unsubscribe from stores
        unsubscribeMode();
        unsubscribeSelectedBot();
        unsubscribeBots();
        unsubscribePlacing();
    });

    // Function to update a bot in the store
    function updateBotInStore(updatedBot: BotData) {
        upsertBot(updatedBot);
    }

    function handleSelectBot(bot: BotData | null) {
        const notice = get(botTelemetryNoticeStore);
        if (notice && bot?.id !== notice.botId) botTelemetryNoticeStore.set(null);
        selectBot(bot || undefined);
    }

    // What New bot's Advanced settings hold. Here and not in the form, because the form is rebuilt when the first bot
    // of a room fails to create.
    let newBotAdvancedOpen = false;
    let newBotTelemetryOn = true;

    function handleCreateBot() {
        newBotAdvancedOpen = false;
        newBotTelemetryOn = true;
        botEditorModeStore.set("create");
    }

    async function handleCreateBotSubmit(name: string, textureId: string, telemetryOn: boolean) {
        if (!botApiService.isInitialized()) {
            error = "API service not initialized";
            return;
        }

        isLoading = true;
        error = null;
        // The room the bot is made in: the person may move to another room while it is being made
        const createdInRoomId = botApiService.getRoomId();

        try {
            // A new bot starts on Universe AI when Orbit says it is ready (#374). If Orbit can't say (an older Orbit), or
            // Universe AI isn't set up, it gets the first available provider, as it always did.
            let aiProviderRef: string | undefined = newBotRef(await botApiService.getBotAiOptions());
            try {
                const providers = aiProviderRef ? [] : await botApiService.getAvailableAIProviders(true);
                if (providers.length > 0) {
                    // Select first available provider (prefer enabled, but allow disabled if that's all we have)
                    const enabledProvider = providers.find((p) => p.enabled);
                    aiProviderRef = enabledProvider?.providerId || providers[0].providerId;
                }
            } catch (e) {
                console.warn("[BotEditor] Failed to load AI providers for auto-selection:", e);
                // Continue without provider - user can set it later
            }

            // Create bot via API (will be placed after user clicks on map)
            const createdBot = await botApiService.createBot({
                roomId: "", // Will be set from service's roomId
                name,
                characterTextureId: textureId,
                enabled: true,
                behaviorType: "idle",
                behaviorConfig: {
                    behaviorType: "idle",
                    assignedSpace: {
                        center: { x: 0, y: 0 },
                        radius: 0, // Idle bots default to radius 0 (stationary)
                    },
                },
                chatInstructions: "",
                aiProviderRef,
            });

            // Convert API response to BotData format
            const apiTextureId = typeof createdBot.characterTextureId === "string" ? createdBot.characterTextureId : "";
            const newBot: BotData = {
                id: createdBot.id,
                botId: createdBot.id,
                name: createdBot.name,
                description: typeof createdBot.description === "string" ? createdBot.description : undefined,
                characterTexture: apiTextureId,
                characterTextureIds: apiTextureId ? [apiTextureId] : [],
                companionTextureId:
                    typeof createdBot.companionTextureId === "string" ? createdBot.companionTextureId : null,
                behaviorType: createdBot.behaviorType as "idle" | "patrol" | "social",
                enabled: createdBot.enabled ?? true,
                behaviorConfig: createdBot.behaviorConfig || {
                    behaviorType: createdBot.behaviorType as "idle" | "patrol" | "social",
                    assignedSpace: {
                        center: { x: 0, y: 0 },
                        radius: 0,
                    },
                },
                aiProviderRef: createdBot.aiProviderRef || aiProviderRef,
                chatInstructions: createdBot.chatInstructions || "",
                createdAt: createdBot.createdAt || new Date().toISOString(),
                updatedAt: createdBot.updatedAt || new Date().toISOString(),
                createdBy: createdBot.createdBy || null,
                updatedBy: createdBot.updatedBy || null,
            };

            // Bot chat telemetry is on for a new bot; only an off needs saving. If that cannot be saved the bot still
            // exists, so say so (its Advanced settings can set it) instead of leaving it on without a word.
            let telemetryNotSaved = false;
            if (!telemetryOn) {
                try {
                    await botApiService.saveBotTelemetry(createdBot.id, false);
                } catch (e) {
                    console.error("[BotEditor] Failed to save bot chat telemetry for the new bot:", e);
                    telemetryNotSaved = true;
                }
            }

            // The person is in another room now: the bot belongs to the room it was made in, so this room's list and
            // notes are not touched
            if (botApiService.getRoomId() !== createdInRoomId) {
                return;
            }

            // The person may have left the form while the bot was being made: the bot exists, so it is listed (and the
            // note shown if its telemetry off was not saved), but placement is not theirs to resume
            if (destroyed || get(botEditorModeStore) !== "create") {
                upsertBot(newBot);
                if (telemetryNotSaved) {
                    botTelemetryNoticeStore.set({
                        botId: newBot.id,
                        text: get(LL).mapEditor.edit.bots.page.telemetry.createdButNotSaved(),
                    });
                }
                return;
            }

            // Close modal

            // Start placement mode - user will click on map to set position
            startPlacingBot(newBot);
            if (telemetryNotSaved) {
                botTelemetryNoticeStore.set({
                    botId: newBot.id,
                    text: get(LL).mapEditor.edit.bots.page.telemetry.createdButNotSaved(),
                });
            }
        } catch (e) {
            console.error("[BotEditor] Failed to create bot:", e);
            error = e instanceof Error ? e.message : "Failed to create bot";
        } finally {
            isLoading = false;
        }
    }

    function handleBackToList() {
        botTelemetryNoticeStore.set(null);
        selectBot(undefined);
        botEditorModeStore.set("list");
    }

    async function handleSave() {
        if (!selectedBot || !botApiService.isInitialized()) {
            return;
        }

        isLoading = true;
        error = null;

        try {
            // Convert BotData to API format
            // Ensure behaviorType is never undefined - check both top-level and behaviorConfig
            const behaviorType = selectedBot.behaviorType || selectedBot.behaviorConfig?.behaviorType || "idle";

            const updateData = {
                name: selectedBot.name,
                description: selectedBot.description,
                characterTextureId: selectedBot.characterTexture,
                companionTextureId: selectedBot.companionTextureId ?? null,
                enabled: selectedBot.enabled,
                behaviorType, // Guaranteed to be set
                behaviorConfig: selectedBot.behaviorConfig,
                aiProviderRef: selectedBot.aiProviderRef,
                chatInstructions: selectedBot.chatInstructions,
            };

            const botId = selectedBot.id;
            // The page's record as sent: what the save answers is read against it
            const sent = selectedBot;
            const updatedBot = await queueBotSave(botId, () => botApiService.updateBot(botId, updateData));
            const botData = botDataFromSave(updatedBot, sent);

            // Update store
            updateBotInStore(botData);
        } catch (e) {
            console.error("[BotEditor] Failed to save bot:", e);

            // Check if it's an authentication error
            const isAuthError = (e as Error & { isAuthError?: boolean })?.isAuthError === true;
            if (isAuthError) {
                error = (e as Error).message;
            } else {
                error = e instanceof Error ? e.message : "Failed to save Brick";
            }
        } finally {
            isLoading = false;
        }
    }

    function handleDelete() {
        // A second tap on Delete while the first is still running would send a second delete, which Orbit
        // answered with "Internal server error" although the bot was gone.
        if (isLoading) return;
        void deleteSelectedBot();
    }

    async function deleteSelectedBot() {
        if (!selectedBot?.id || !botApiService.isInitialized()) {
            return;
        }

        isLoading = true;
        error = null;

        try {
            // Despawn the bot first (so it disappears immediately)
            const despawnResult = await botApiService.despawnBot(selectedBot.id);
            console.log("[BotEditor] Despawn result:", despawnResult);

            // Then delete from Admin API
            await botApiService.deleteBot(selectedBot.id);

            // Remove from store
            removeBot(selectedBot.id);
            // After delete, return to list
            handleBackToList();
        } catch (e) {
            console.error("[BotEditor] Failed to delete bot:", e);

            // Check if it's an authentication error
            const isAuthError = (e as Error & { isAuthError?: boolean })?.isAuthError === true;
            if (isAuthError) {
                error = (e as Error).message;
            } else {
                error = e instanceof Error ? e.message : "Failed to delete Brick";
            }
        } finally {
            isLoading = false;
        }
    }

    function handleCancelPlacement() {
        cancelPlacement();
    }

    /** "Add here" on one of the person's own Bricks (game #2005): they pick its spot on the map as for any room bot. */
    function handleAddBrickHere(brick: { id: string; name: string; description: string | null; look: string | null }) {
        startPlacingBot({
            id: brick.id,
            botId: brick.id,
            name: brick.name,
            description: brick.description ?? undefined,
            characterTexture: brick.look ?? "",
            characterTextureIds: brick.look ? [brick.look] : [],
            behaviorType: "idle",
            behaviorConfig: { behaviorType: "idle", assignedSpace: { center: { x: 0, y: 0 }, radius: 0 } },
            enabled: true,
            brickHome: true,
        });
    }

    // The spot was picked: the Brick gets its home there, and the room's list shows it
    const stopHearingBricks = onBrickPlaced((brick, spot) => {
        placeBrickHere(brick, spot)
            .then((placed) => {
                const ll = get(LL);
                if (!placed.ok)
                    warningMessageStore.addWarningMessage(ll.chat.brick.placeFailed({ name: brick.name ?? "" }));
                else if (placed.keyNotLent)
                    warningMessageStore.addWarningMessage(ll.chat.brick.keyNotLent({ name: brick.name ?? "" }));
            })
            .catch((e) => console.error(e));
    });

    function handleLocateBot(botId: string) {
        botEditorTool.panToBot(botId);
    }

    // The bot page's back circle sits in the panel's title, next to "Bots"
    function backToList() {
        // Flush while the bot is still selected: only changes to the selected bot are saved
        detailView?.flushPendingSaves();
        handleBackToList();
    }
    // While its companion is picked, the title is the bot's name over "Companion" and the back circle returns to
    // the bot's page, leaving the companion as it was
    let editingCompanion = false;
    // Its WOKA the same way: the bot's name over "Body", and the back circle returns to the page
    let editingTexture = false;
    // Who may use it the same way: the bot's name over a role's or person's name (or "Add role or person"), and the
    // back circle returns to the bot's page
    let editingRuleId: string | null = null;
    let addingRule = false;
    // Advanced settings the same way
    let editingAdvanced = false;
    // And Usage's screens: who uses it, what it ran on, its limits
    let usageScreen: UsageScreen | null = null;
    // And Tools' screens: a server, one of its headings, Asking for approvals. Back from a heading returns to its server.
    let toolsScreen: ToolsScreen | null = null;
    // And the files on a Brick's computer: the folder shown ("" is home). Back goes up a folder, then to the page.
    let computerFolder: string | null = null;
    const folderAbove = (folder: string) => folder.slice(0, Math.max(0, folder.lastIndexOf("/")));
    // A folder's path reads left to right in every language, so its names keep their order
    const folderTitle = (folder: string, home: string) =>
        folder === "" ? home : `\u2066${folder.split("/").join(" / ")}\u2069`;
    // The store is passed in (not read inside) so the panel title is worked out again when a server is renamed
    function toolsScreenTitle(screen: ToolsScreen, botId: string, store: BotToolsState | undefined): string {
        const tools = $LL.mapEditor.edit.bots.page.tools;
        if (screen.kind === "approvals") return tools.approvals.title();
        const held = store && store.botId === botId ? store : undefined;
        const server = held?.servers?.find((one) => one.id === screen.serverId)?.name ?? "";
        return screen.kind === "server" ? server : `${server} · ${tools.headings[screen.heading].title()}`;
    }
    function backFromTools(screen: ToolsScreen): ToolsScreen | null {
        return screen.kind === "heading" ? { kind: "server", serverId: screen.serverId } : null;
    }
    function usageScreenTitle(screen: UsageScreen, name: string): string {
        const usage = $LL.mapEditor.edit.bots.page.usage;
        return screen === "people"
            ? usage.whoTitle({ name })
            : screen === "ranOn"
            ? usage.ranOnTitle()
            : usage.limitsTitle();
    }
    // Under the title: how many people in the range on Who uses, the range itself on the other two
    function usageScreenSubtitle(screen: UsageScreen, state: BotUsageState | undefined, botId: string): string {
        const usage = $LL.mapEditor.edit.bots.page.usage;
        const data = state?.botId === botId ? state.data : undefined;
        // The range of the numbers on screen, which is the one picked once it has loaded
        const range = data?.range ?? (state?.botId === botId ? state.range : "7d");
        if (screen === "people" && data) {
            const words =
                range === "today" ? usage.rangeToday() : range === "30d" ? usage.rangeMonth() : usage.rangeWeek();
            return usage.peopleCount({ count: data.totals.people, range: words });
        }
        return range === "today"
            ? usage.subtitleToday()
            : range === "30d"
            ? usage.subtitleMonth()
            : usage.subtitleWeek();
    }
    function editedRuleName(ruleId: string | null, botId: string | undefined, someone: string): string | undefined {
        const held = get(botPermissionsStore);
        const rule = ruleId && held && held.botId === botId ? held.data?.rules.find((r) => r.id === ruleId) : undefined;
        return rule ? ruleName(rule, someone) : undefined;
    }
    $: editPanelBackStore.set(
        currentMode === "detail" && selectedBot && (addingRule || editingRuleId)
            ? {
                  onBack: () => {
                      addingRule = false;
                      editingRuleId = null;
                  },
                  label: $LL.mapEditor.edit.bots.page.access.back({ name: selectedBot.name ?? "" }),
                  title: selectedBot.name || undefined,
                  subtitle: addingRule
                      ? $LL.mapEditor.edit.bots.page.access.addTitle()
                      : editedRuleName(editingRuleId, selectedBot.id, $LL.mapEditor.edit.bots.page.access.someone()) ??
                        $LL.mapEditor.edit.bots.page.access.title(),
              }
            : currentMode === "detail" && selectedBot && editingTexture
            ? {
                  onBack: () => (editingTexture = false),
                  label: $LL.mapEditor.edit.bots.page.companion.back({ name: selectedBot.name ?? "" }),
                  title: selectedBot.name || undefined,
                  subtitle: $LL.mapEditor.edit.bots.page.body.title(),
              }
            : currentMode === "detail" && selectedBot && computerFolder !== null
            ? {
                  onBack: () => (computerFolder = computerFolder ? folderAbove(computerFolder) : null),
                  label: $LL.mapEditor.edit.bots.page.companion.back({
                      name: computerFolder
                          ? folderAbove(computerFolder) || $LL.chat.brick.computerFiles.home()
                          : selectedBot.name ?? "",
                  }),
                  title: $LL.chat.brick.computerFiles.title({ name: selectedBot.name || "Brick" }),
                  subtitle: folderTitle(computerFolder, $LL.chat.brick.computerFiles.home()),
              }
            : currentMode === "detail" && selectedBot && usageScreen
            ? {
                  onBack: () => (usageScreen = null),
                  label: $LL.mapEditor.edit.bots.page.companion.back({ name: selectedBot.name ?? "" }),
                  title: usageScreenTitle(usageScreen, selectedBot.name || "Brick"),
                  subtitle: usageScreenSubtitle(usageScreen, $botUsageStore, selectedBot.id),
              }
            : currentMode === "detail" && selectedBot && toolsScreen
            ? {
                  onBack: () => toolsScreen && (toolsScreen = backFromTools(toolsScreen)),
                  label:
                      toolsScreen.kind === "heading"
                          ? $LL.mapEditor.edit.bots.page.companion.back({
                                name: toolsScreenTitle(
                                    { kind: "server", serverId: toolsScreen.serverId },
                                    selectedBot.id,
                                    $botToolsStore
                                ),
                            })
                          : $LL.mapEditor.edit.bots.page.companion.back({ name: selectedBot.name ?? "" }),
                  title: toolsScreenTitle(toolsScreen, selectedBot.id, $botToolsStore),
                  subtitle: selectedBot.name || undefined,
              }
            : currentMode === "detail" && selectedBot && editingAdvanced
            ? {
                  onBack: () => (editingAdvanced = false),
                  label: $LL.mapEditor.edit.bots.page.companion.back({ name: selectedBot.name ?? "" }),
                  title: $LL.mapEditor.edit.bots.page.telemetry.title(),
                  subtitle: selectedBot.name || undefined,
              }
            : currentMode === "detail" && selectedBot && editingCompanion
            ? {
                  onBack: () => (editingCompanion = false),
                  label: $LL.mapEditor.edit.bots.page.companion.back({ name: selectedBot.name ?? "" }),
                  title: selectedBot.name || undefined,
                  subtitle: $LL.mapEditor.edit.bots.page.companion.title(),
              }
            : (currentMode === "detail" || currentMode === "waypoint-edit") && selectedBot
            ? { onBack: backToList, label: $LL.mapEditor.edit.bots.page.back() }
            : currentMode === "create"
            ? { onBack: handleBackToList, label: $LL.mapEditor.edit.bots.page.back() }
            : undefined
    );

    // Editing a route or placing a new bot: the panel tucks away to show the map. A route takes the pill at the top
    // over (whose route and how many stops, with Done, Undo and Redo); placing puts up the bar at the bottom (whose
    // spot to tap, with Cancel). A line at the top of the map says what to do.
    let bottomBarShown = false;
    $: syncMapJob(
        currentMode === "waypoint-edit" && selectedBot
            ? routePill(selectedBot, $routeUndoCountStore, $routeRedoCountStore, $mobileLayoutStore, $LL)
            : undefined,
        $placingBotStore ? placeBar($placingBotStore, $mobileLayoutStore, $LL) : undefined
    );

    function syncMapJob(pill: EditPillOverride | undefined, bar: PlacingBar | undefined) {
        if (!pill && !bar) {
            hideBottomBar();
            return;
        }
        if (!bottomBarShown) {
            bottomBarShown = true;
            mapEditorVisibilityStore.set(false);
        }
        editPillStore.set(pill);
        editPlacingBarStore.set(pill ? undefined : bar);
    }

    // The translations come in as an argument so the pill follows a change of language
    function routePill(
        bot: BotData,
        undoCount: number,
        redoCount: number,
        phone: boolean,
        ll: TranslationFunctions
    ): EditPillOverride {
        const page = ll.mapEditor.edit.bots.page;
        const stops = routeStops(bot).length;
        const loops = bot.behaviorConfig.loop !== false;
        return {
            title: page.route.title({ name: bot.name || "" }),
            subtitle: `${page.moves.stops({ count: stops })} · ${
                loops ? page.moves.loops() : page.moves.backAndForthBrief()
            }`,
            hint: phone ? page.route.hintPhone() : page.route.hintDesktop(),
            onDone: stopWaypointEditing,
            onUndo: undoRouteChange,
            onRedo: redoRouteChange,
            canUndo: undoCount > 0,
            canRedo: redoCount > 0,
            doneTestId: "bot-route-done",
            undoTestId: "bot-route-undo",
            redoTestId: "bot-route-redo",
        };
    }

    // A new bot waits for its spot: the map must stay visible, so the panel never covers it (on a phone it did)
    function placeBar(bot: BotData, phone: boolean, ll: TranslationFunctions): PlacingBar {
        const page = ll.mapEditor.edit.bots.page;
        return {
            title: page.place.title({ name: bot.name || "" }),
            subtitle: phone ? page.place.tap() : page.place.click(),
            icon: IconMapPin,
            hint: phone ? page.place.hintPhone() : page.place.hintDesktop(),
            actions: [
                {
                    label: page.place.cancel(),
                    kind: "secondary",
                    testId: "bot-place-cancel",
                    onClick: handleCancelPlacement,
                },
            ],
        };
    }

    function hideBottomBar() {
        if (!bottomBarShown) return;
        bottomBarShown = false;
        editPillStore.set(undefined);
        editPlacingBarStore.set(undefined);
        mapEditorVisibilityStore.set(true);
    }

    onDestroy(() => {
        stopHearingBricks();
        hideBottomBar();
        editPanelBackStore.set(undefined);
    });
</script>

<div class="bot-editor flex flex-col h-full min-h-0">
    {#if $botTelemetryNoticeStore}
        <div class="bg-red-500/20 border border-red-500/50 rounded-lg p-4 m-4" data-testid="bot-telemetry-notice">
            <p class="text-red-200 text-sm">{$botTelemetryNoticeStore.text}</p>
            <button
                class="mt-2 px-3 py-1 bg-red-500/20 text-red-200 rounded hover:bg-red-500/30 text-xs"
                on:click={() => botTelemetryNoticeStore.set(null)}
            >
                {$LL.mapEditor.edit.bots.page.telemetry.dismiss()}
            </button>
        </div>
    {/if}
    {#if error}
        <div class="bg-red-500/20 border border-red-500/50 rounded-lg p-4 m-4">
            <p class="text-red-200 text-sm">{error}</p>
            <button
                class="mt-2 px-3 py-1 bg-red-500/20 text-red-200 rounded hover:bg-red-500/30 text-xs"
                on:click={() => loadBots()}
            >
                Retry
            </button>
        </div>
    {/if}

    {#if isLoading && bots.length === 0}
        <div class="flex items-center justify-center h-full">
            <div class="text-center">
                <div class="animate-spin rounded-full h-8 w-8 border-b-2 border-white mx-auto mb-2" />
                <p class="text-white/70 text-sm">Loading Bricks...</p>
            </div>
        </div>
    {:else if currentMode === "list" || currentMode === "placing"}
        <BotList
            {bots}
            onSelectBot={handleSelectBot}
            onCreateBot={handleCreateBot}
            onAddBrickHere={handleAddBrickHere}
        />
    {:else if currentMode === "create"}
        <NewBotView
            busy={isLoading}
            bind:advancedOpen={newBotAdvancedOpen}
            bind:telemetryOn={newBotTelemetryOn}
            onCreate={handleCreateBotSubmit}
            onCancel={handleBackToList}
        />
    {:else if currentMode === "detail" || currentMode === "waypoint-edit"}
        {#if selectedBot}
            <BotDetailView
                bind:this={detailView}
                bind:editingCompanion
                bind:editingTexture
                bind:editingRuleId
                bind:addingRule
                bind:editingAdvanced
                bind:usageScreen
                bind:toolsScreen
                bind:computerFolder
                bot={selectedBot}
                onSave={handleSave}
                onDelete={handleDelete}
                onLocate={() => selectedBot && handleLocateBot(selectedBot.id)}
            />
        {:else}
            <div class="flex items-center justify-center h-full text-white/60">
                <p>No Brick selected</p>
            </div>
        {/if}
    {/if}
</div>

<style>
    .bot-editor {
        color: white;
    }
</style>
