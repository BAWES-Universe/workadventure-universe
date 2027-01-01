<script context="module" lang="ts">
    // The group left open, so the next bot opens on the same one
    let lastOpenGroup: string | undefined;

    /** The next page opens on this group: a goal tapped on the Goals and tasks page opens on its Brick's own Goals and tasks. */
    export function openNextOn(group: string): void {
        lastOpenGroup = group;
    }
</script>

<script lang="ts">
    // The bot page, like a GPT or Discord bot's settings: the bot itself on top (its WOKA in a circle, its name and
    // description edited in place, its on/off switch, a Show on map button), then Mind, Personality, Behavior, Skills
    // and Companion, one open at a time, then who made it and Delete. Changes save on their own.
    import { onMount, onDestroy } from "svelte";
    import { get } from "svelte/store";
    import LL from "../../../../i18n/i18n-svelte";
    import { ABSOLUTE_PUSHER_URL } from "../../../Enum/ComputedConst";
    import { mobileLayoutStore } from "../../../Stores/MobileLayoutStore";
    import type { BotAiOptions, BotData, BrickChange, BrickPageWay } from "../types";
    import WokaImage from "../../../Components/Woka/WokaImage.svelte";
    import { botPreviewsStore, selectedBotStore, startWaypointEditing, upsertBot } from "../stores/BotEditorStore";
    import { botApiService } from "../services/BotApiService";
    import { setBotEnabled } from "../services/botEnabled";
    import { botWokaCatalogStore, ensureBotWokaCatalog } from "../stores/BotWokaCatalogStore";
    import {
        botCompanionCatalogStore,
        ensureBotCompanionCatalog,
        findCompanion,
    } from "../stores/BotCompanionCatalogStore";
    import { botPermissionsStore } from "../stores/BotPermissionsStore";
    import { isOpenToEveryone } from "../accessModel";
    import { botTelemetryStore, loadBotTelemetry, setBotTelemetry } from "../stores/BotTelemetryStore";
    import { brickAnswersChanged } from "../../../Chat/Bots/BotAnswers";
    import { botUsageStore } from "../stores/BotUsageStore";
    import { UNIVERSE_AI_REF } from "../mindModel";
    import type { UsageScreen } from "../usageModel";
    import type { ToolsScreen } from "../toolsModel";
    import { openDrive } from "../../../Chat/Bricks/Drive/openDrive";
    import BrickGoalsGroup from "../../../Chat/Bricks/BrickGoalsGroup.svelte";
    import BrickMemoryGroup from "../../../Chat/Bricks/BrickMemoryGroup.svelte";
    import BrickAppsRow from "../../../Chat/Bricks/Apps/BrickAppsRow.svelte";
    import BrickWebsiteRows from "../../../Chat/Bricks/BrickWebsiteRows.svelte";
    import ComputerGroup from "../../../Chat/Bricks/Computer/ComputerGroup.svelte";
    import BrickMadeFrom from "../../../Chat/Bricks/Templates/BrickMadeFrom.svelte";
    import BrickTemplateGroup from "../../../Chat/Bricks/Templates/BrickTemplateGroup.svelte";
    import type { UpdateField } from "../../../Chat/Bricks/Templates/Template";
    import { brickComputers } from "../../../Chat/Bricks/Computer/BrickComputerStore";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import BrickLookPicker from "../../../Chat/Bricks/BrickLookPicker.svelte";
    import BotWokaPicker from "./BotWokaPicker.svelte";
    import BotCompanionPicker from "./BotCompanionPicker.svelte";
    import BotRuleScreen from "./BotRuleScreen.svelte";
    import BotRuleAdd from "./BotRuleAdd.svelte";
    import PageSwitch from "./page/PageSwitch.svelte";
    import PageGroup from "./page/PageGroup.svelte";
    import BehaviorGroup from "./page/BehaviorGroup.svelte";
    import MindGroup from "./page/MindGroup.svelte";
    import VisionGroup from "./page/VisionGroup.svelte";
    import SayGroup from "./page/SayGroup.svelte";
    import VoiceGroup from "./page/VoiceGroup.svelte";
    import ToolsGroup from "./page/ToolsGroup.svelte";
    import PermissionsGroup from "./page/PermissionsGroup.svelte";
    import LimitSuggestion from "./page/LimitSuggestion.svelte";
    import BotFooter from "./page/BotFooter.svelte";
    import PageNote from "./page/PageNote.svelte";
    import TelemetryCard from "./page/TelemetryCard.svelte";
    import UsageGroup from "./page/UsageGroup.svelte";
    import MakerAskedCard from "./page/MakerAskedCard.svelte";
    import BotUsageScreen from "./BotUsageScreen.svelte";
    import BotToolsServerScreen from "./BotToolsServerScreen.svelte";
    import BotToolsHeadingScreen from "./BotToolsHeadingScreen.svelte";
    import BotToolsApprovalsScreen from "./BotToolsApprovalsScreen.svelte";
    import {
        brickAfterTemplate,
        brickChangeBetween,
        brickPutBack,
        brickSavedAfter,
        brickSavedOf,
        emptyBrickSaved,
        type BrickSaved,
    } from "./brickSaves";
    import { templateSync } from "./templateSync";
    import { IconAdjustmentsHorizontal, IconCurrentLocation, IconPaw, IconPencil, IconFolder } from "@wa-icons";

    export let bot: BotData | null = null;
    export let onSave: () => void;
    export let onDelete: () => void;
    export let onLocate: (() => void) | undefined = undefined;
    /**
     * Set when the page is a Brick's own (game #1996): a bot with an owner and no room. Its changes go through the
     * Brick's own route instead of the room editor, its look is drawn by the Brick page (the "look" slot), and only the
     * parts a Brick has so far are shown. Each other part comes to it with its own issue.
     */
    export let brick: BrickPageWay | undefined = undefined;
    /** Set while a Brick's delete is on its way: its question's buttons wait. */
    export let deleting = false;

    let currentBot: BotData | null = null;
    /** What "Runs on" offers this bot, as the Mind group loads it: the Tools group's reply limits come from it */
    let aiOptions: BotAiOptions | null = null;
    /** The bot `aiOptions` were loaded for: another bot on the panel must not be shown the previous one's answer */
    let aiOptionsBotId: string | undefined | null = null;
    $: if (currentBot && currentBot.id !== aiOptionsBotId) {
        aiOptionsBotId = currentBot.id;
        aiOptions = null;
    }
    // A named function, not one written inline: Svelte hands an inline one to the Mind group again each time `aiOptions`
    // changes (#1540)
    function takeAiOptions(loaded: BotAiOptions | null) {
        aiOptions = loaded;
    }
    /** The WOKA picker fills the panel in place of the page, as the companion picker does */
    export let editingTexture = false;
    /** The companion picker fills the panel in place of the page (BotEditor puts its title and back circle up) */
    export let editingCompanion = false;
    /** One role's or person's rules fill the panel in place of the page (BotEditor puts its title and back circle up) */
    export let editingRuleId: string | null = null;
    /** Adding a role or person fills the panel in place of the page */
    export let addingRule = false;
    /** Advanced settings (Bot chat telemetry) fill the panel in place of the page */
    export let editingAdvanced = false;
    /** One of Usage's screens: who uses the bot, what it ran on, its limits */
    export let usageScreen: UsageScreen | null = null;
    /** One of Tools' screens: a server, one of its headings, or Asking for approvals */
    export let toolsScreen: ToolsScreen | null = null;
    $: telemetryState = $botTelemetryStore && $botTelemetryStore.botId === bot?.id ? $botTelemetryStore : undefined;
    // A Brick's chats are its owner's: Orbit keeps every Brick's chat text out of analytics and the admin pages
    // (lib/bot-privacy.ts), so its Advanced settings show bot chat telemetry off and locked, with nothing to read.
    $: telemetryLocked = telemetryState?.data?.universeHides === true;
    $: advancedBrief = brick
        ? $LL.mapEditor.edit.bots.page.telemetry.briefOff()
        : !telemetryState
        ? $LL.mapEditor.edit.bots.page.telemetry.briefLoading()
        : telemetryState.status === "failed"
        ? $LL.mapEditor.edit.bots.page.telemetry.briefFailed()
        : !telemetryState.data
        ? $LL.mapEditor.edit.bots.page.telemetry.briefLoading()
        : telemetryLocked
        ? $LL.mapEditor.edit.bots.page.telemetry.briefLocked()
        : telemetryState.data.on
        ? $LL.mapEditor.edit.bots.page.telemetry.briefOn()
        : $LL.mapEditor.edit.bots.page.telemetry.briefOff();
    function changeTelemetry(next: boolean) {
        if (currentBot) void setBotTelemetry(currentBot.id, next);
    }
    let telemetryLoadedFor: string | undefined;
    $: if (bot && !brick && bot.id !== telemetryLoadedFor) {
        telemetryLoadedFor = bot.id;
        void loadBotTelemetry(bot.id);
    }
    // Opening Advanced settings after the read failed asks Orbit again (once per opening), so there is no need to leave
    // the bot to retry
    let advancedWasOpen = false;
    $: {
        if (editingAdvanced && !advancedWasOpen && bot && !brick && telemetryState?.status === "failed") {
            void loadBotTelemetry(bot.id);
        }
        advancedWasOpen = editingAdvanced;
    }
    let switching = false;
    let switchError: string | null = null;
    // Every group starts closed, Usage too, so the page shows all of them; the one last opened stays open
    let openGroup: string | undefined = lastOpenGroup;

    function toggleGroup(id: string) {
        openGroup = openGroup === id ? undefined : id;
        lastOpenGroup = openGroup;
        if (openGroup === "say") void readAnswers();
    }

    /**
     * How much a Brick says can also be changed in its chat ("Undo" too), so the page reads it again when its group opens and
     * when a change arrives in a chat. A choice made here that is still on its way is left as it is.
     */
    async function readAnswers() {
        const id = currentBot?.id;
        if (!brick || !id || !botApiService.isInitialized()) return;
        // While a save is queued or on its way, what the page shows may match what was saved and still be a newer choice
        // waiting its turn: the read waits until the queue is done
        if (brickFlushes > 0) {
            readAgain = true;
            return;
        }
        const read = ++answersRead;
        try {
            const fresh = await botApiService.getBot(id);
            // A later read, a choice made here or another Brick's page has taken its place
            if (read !== answersRead || !currentBot || currentBot.id !== id || !brickSaved) return;
            if (brickFlushes > 0) {
                readAgain = true;
                return;
            }
            if (currentBot.behaviorConfig?.answerLength !== brickSaved.behavior.answerLength) return;
            const answerLength = fresh.behaviorConfig?.answerLength;
            currentBot = { ...currentBot, behaviorConfig: { ...currentBot.behaviorConfig, answerLength } };
            brickSaved = { ...brickSaved, behavior: { ...brickSaved.behavior, answerLength } };
        } catch (error) {
            console.warn("[BotDetailView] Could not read how much the Brick says:", error);
        }
    }

    /** Only the newest read of how much the Brick says is applied: whatever is newer than one still out moves this on */
    let answersRead = 0;
    /** Field saves asked for and not finished, and whether a read of how much it says is waiting for them */
    let brickFlushes = 0;
    let readAgain = false;

    function handleTextureKeydown(e: KeyboardEvent) {
        if (e.key === "Escape") {
            editingTexture = false;
            editingCompanion = false;
            editingRuleId = null;
            addingRule = false;
            editingAdvanced = false;
            usageScreen = null;
            // The Tools screens stay while Escape is pressed in a field or with the server form open: that Escape is for them
            const inField = e.target instanceof HTMLElement && e.target.closest("input, textarea, select") !== null;
            if (!inField && !document.querySelector("[data-mcp-modal]")) toolsScreen = null;
        }
    }

    // Asked once per bot, when the owner gives an open bot a tool (anyone who can walk up to it could make it use that tool)
    let toolBaseline: number | undefined;
    let toolAdded = false;
    function limitAsked(botId: string, set?: boolean): boolean {
        const key = `bot-limit-asked:${botId}`;
        try {
            if (set) localStorage.setItem(key, "1");
            return localStorage.getItem(key) === "1";
        } catch {
            return false;
        }
    }
    // Tried again for as long as this page is open: without storage the card still closes once answered
    let askedNow = false;
    function onToolCount(count: number) {
        if (toolBaseline === undefined || count < toolBaseline) {
            toolBaseline = count;
        } else if (count > toolBaseline) {
            toolBaseline = count;
            toolAdded = true;
        }
    }
    function answerLimit(choose: boolean) {
        if (currentBot) limitAsked(currentBot.id, true);
        askedNow = true;
        toolAdded = false;
        if (choose) {
            openGroup = "access";
            lastOpenGroup = openGroup;
        }
    }
    // The maker sees how many people asked for more replies while the bot runs on Universe AI
    $: usageNow = currentBot && $botUsageStore?.botId === currentBot.id ? $botUsageStore.data : undefined;
    $: askedUsage =
        usageNow &&
        usageNow.viewerIsMaker &&
        usageNow.limits.askedMaker > 0 &&
        (currentBot?.aiProviderRef
            ? currentBot.aiProviderRef === UNIVERSE_AI_REF
            : usageNow.ranOn[usageNow.ranOn.length - 1]?.kind !== "own-key")
            ? usageNow
            : undefined;
    function openMind() {
        openGroup = "mind";
        lastOpenGroup = openGroup;
    }
    $: permissions = $botPermissionsStore;
    $: openData = currentBot && permissions?.botId === currentBot.id ? permissions.data : undefined;
    $: askLimit =
        toolAdded &&
        !askedNow &&
        !!currentBot &&
        !!openData &&
        isOpenToEveryone(openData) &&
        !limitAsked(currentBot.id);

    // Subscribe to store for real-time updates from map
    const unsubscribe = selectedBotStore.subscribe((storeBot) => {
        // A provider pick Orbit refused is put back in the store with its model (see BotEditor). Taken from there, the
        // picker shows the provider and model that are really saved, and the next edit does not send the refused ones.
        if (
            storeBot &&
            currentBot &&
            storeBot.id === currentBot.id &&
            storeBot.aiProviderRef !== currentBot.aiProviderRef
        ) {
            currentBot = { ...currentBot, aiProviderRef: storeBot.aiProviderRef, aiModel: storeBot.aiModel };
        }
        if (storeBot && currentBot && storeBot.id === currentBot.id && storeBot.behaviorConfig) {
            // Take the whole behavior config from the store, not just the assigned space: the map also changes the
            // detection range and waypoints, and autoSave() writes currentBot back to the store, so any field left
            // stale here would undo the map change on the next edit (e.g. typing chat instructions)
            currentBot.behaviorConfig = {
                ...storeBot.behaviorConfig,
                assignedSpace: storeBot.behaviorConfig.assignedSpace
                    ? { ...storeBot.behaviorConfig.assignedSpace }
                    : currentBot.behaviorConfig?.assignedSpace ?? { center: { x: 0, y: 0 }, radius: 0 },
            };
            currentBot = currentBot; // Trigger reactivity
        }
    });

    onDestroy(() => {
        unsubscribe();
        // Leaving the view right after an edit would otherwise lose it. When the whole editor closes, BotEditor
        // calls flushPendingSaves() itself first: Svelte runs a parent's onDestroy before its children's, so by now
        // BotEditor would no longer be listening for the store update this makes.
        flushPendingSaves();
        retired = true;
    });

    /** Set when the view is gone: a save that ends after that never starts another from a view nobody sees. */
    let retired = false;

    /** Run pending debounced saves now rather than dropping them */
    export function flushPendingSaves() {
        if (autoSaveTimeout) {
            clearTimeout(autoSaveTimeout);
            autoSaveTimeout = null;
            flushAutoSave();
        }
        if (nameSaveTimeout) {
            clearTimeout(nameSaveTimeout);
            nameSaveTimeout = null;
            flushNameSave();
        }
    }

    // Initialize from prop - handle both bot changes and bot becoming null
    $: if (bot) {
        if (bot.id !== currentBot?.id) {
            // Another bot: its page opens, not the last one's pickers
            editingCompanion = false;
            editingTexture = false;
            editingRuleId = null;
            addingRule = false;
            editingAdvanced = false;
            usageScreen = null;
            toolsScreen = null;
            toolBaseline = undefined;
            toolAdded = false;
            askedNow = false;
            // Ensure behaviorType is never undefined - check both top-level and behaviorConfig
            const behaviorType = bot.behaviorType || bot.behaviorConfig?.behaviorType || "idle";

            currentBot = {
                ...bot,
                aiProviderRef: bot.aiProviderRef,
                behaviorType, // Guaranteed to be set
                behaviorConfig: bot.behaviorConfig || {
                    behaviorType,
                    assignedSpace: { center: { x: 0, y: 0 }, radius: 0 },
                },
            };
            if (!currentBot.behaviorConfig.assignedSpace) {
                currentBot.behaviorConfig.assignedSpace = { center: { x: 0, y: 0 }, radius: 0 };
            }
            // Ensure behaviorConfig also has behaviorType set
            if (!currentBot.behaviorConfig.behaviorType) {
                currentBot.behaviorConfig.behaviorType = behaviorType;
            }
            // Reset last saved name when bot changes
            lastSavedName = bot.name || null;
            brickSaved = brickSavedOf(bot);
            answersRead++;
            brickUnsaved.clear();
            templateParts.clear();
        }
    } else {
        // Bot prop became null - clear currentBot to prevent errors
        currentBot = null;
        lastSavedName = null;
    }

    // Debounced auto-save to prevent API calls on every keystroke
    let autoSaveTimeout: ReturnType<typeof setTimeout> | null = null;
    let nameSaveTimeout: ReturnType<typeof setTimeout> | null = null;
    let lastSavedName: string | null = null;
    /**
     * What a Brick's page last saved of the fields it saves from its groups (typing, a pick, a switch), so only a real
     * change is sent and a refused one is put back.
     */
    let brickSaved: BrickSaved = emptyBrickSaved();
    /** Why a Brick's last change was not saved, in a line for the person; cleared by the next one that is. */
    let brickError: string | null = null;

    /** The typed fields of this Brick whose last save failed: the error line stays until each is saved. */
    const brickUnsaved = new Set<string>();
    // Whether the Brick has its computer on: the made-from card reads its setup again when that changes
    $: computerOn = currentBot?.id ? $brickComputers.get(currentBot.id)?.on : undefined;
    const TYPED_FIELDS: ReadonlySet<string> = new Set(["description", "chatInstructions"]);
    /** The last save asked for each Brick: the next one waits for it, so changes reach Orbit in the order they were made. */
    const brickSaving = new Map<string, Promise<boolean>>();

    /**
     * Typed text that failed stays on the page unsaved: the line says so until that text is saved, and a later save of
     * another field does not clear it. A name or switch that failed goes back on its own.
     */
    function noteBrickSave(change: BrickChange, saved: boolean) {
        const typed = Object.keys(change).filter((field) => TYPED_FIELDS.has(field));
        if (saved) typed.forEach((field) => brickUnsaved.delete(field));
        else typed.forEach((field) => brickUnsaved.add(field));
        brickError = !saved || brickUnsaved.size > 0 ? $LL.mapEditor.edit.bots.page.telemetry.saveFailed() : null;
    }

    /** Saves a change of a Brick's page through its own route, after any save of it still on its way. False when it was not saved. */
    function saveBrick(change: BrickChange): Promise<boolean> {
        const way = brick;
        const brickId = currentBot?.id;
        if (!way || !brickId) return Promise.resolve(false);
        const before = brickSaving.get(brickId) ?? Promise.resolve(true);
        const run = before
            .catch(() => false)
            .then(() => way.save(change))
            .catch((error: unknown) => {
                console.error("[BotDetailView] Failed to save a Brick:", error);
                return false;
            })
            .then((saved) => {
                if (brickSaving.get(brickId) === run) brickSaving.delete(brickId);
                noteBrickSave(change, saved);
                return saved;
            });
        brickSaving.set(brickId, run);
        return run;
    }

    /**
     * What a Brick's groups changed since the last save, once typing stopped or a pick was made: its description and
     * Personality, what it runs on and its images (Mind), how it behaves, and its companion. Only what changed is sent. If
     * Orbit refuses it, the page goes back to what was saved, as it does for the switch.
     */
    function flushBrickFields() {
        if (!currentBot || !brick) return;
        const botId = currentBot.id;
        // One save at a time: each one works out what changed when its turn comes, after the one before it has landed, so
        // a late answer never undoes what the person did while it was on its way
        brickFlushes++;
        const flushed = brickQueue.then(async () => {
            if (!currentBot || currentBot.id !== botId) return;
            // Taken template parts this page has not read yet: saving the line or the Personality now would put the old
            // text back over them, so it waits until they are read
            let read = true;
            if (templateParts.waitsFor(["description", "instructions"])) {
                read = await templateParts.sync();
                if (!currentBot || currentBot.id !== botId) return;
            }
            const now = brickSavedOf(currentBot);
            const change = brickChangeBetween(brickSaved, now);
            if (Object.keys(change).length === 0) return;
            // When Orbit could not be reached to read the taken parts, nothing is sent, and that is said like a refused
            // save: the typed text stays on the page, flagged unsaved, and the next change tries again
            const saved = read ? await saveBrick(change) : false;
            if (!read) noteBrickSave(change, false);
            if (currentBot?.id !== botId) return;
            // A read sent while this save was on its way may answer with what was there before it
            if (change.behaviorConfig && "answerLength" in change.behaviorConfig) answersRead++;
            if (saved) {
                brickSaved = brickSavedAfter(brickSaved, now, change);
            } else {
                // Typed text that was refused stays on the page, flagged unsaved: the next change sends it again. The
                // rest (a pick, a switch) goes back to what was saved.
                const rest: BrickChange = { ...change };
                delete rest.description;
                delete rest.chatInstructions;
                currentBot = brickPutBack(currentBot, brickSaved, rest, now);
            }
        });
        brickQueue = flushed.finally(() => {
            if (--brickFlushes > 0 || !readAgain) return;
            readAgain = false;
            if (openGroup === "say") void readAnswers();
        });
    }
    /** The Brick's field saves, in the order they were asked for */
    let brickQueue: Promise<void> = Promise.resolve();

    // Auto-save when currentBot changes (debounced) - for AI config and behavior config only
    function autoSave() {
        if (!currentBot || !currentBot.id) {
            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.warn("[BotDetailView] autoSave called but currentBot is null or has no id");
            }
            return;
        }

        // Clear any pending auto-save
        if (autoSaveTimeout) {
            clearTimeout(autoSaveTimeout);
        }

        // Debounce store update (wait 500ms after last change)
        // This prevents triggering the subscription in BotEditor.svelte on every keystroke
        autoSaveTimeout = setTimeout(() => {
            autoSaveTimeout = null;
            flushAutoSave();
        }, 500);
    }

    function flushAutoSave() {
        if (!currentBot || !currentBot.id) {
            return; // currentBot became null during debounce
        }
        if (brick) {
            flushBrickFields();
            return;
        }
        if (!get(botPreviewsStore).has(currentBot.id)) {
            return; // The bot was deleted: upserting it would bring it back
        }
        if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
            console.log("[BotDetailView] autoSave debounced, updating store");
            console.log("[BotDetailView] currentBot.chatInstructions:", currentBot.chatInstructions?.substring(0, 50));
            console.log("[BotDetailView] currentBot.aiProviderRef:", currentBot.aiProviderRef);
        }
        // Update the store to trigger subscription in BotEditor.svelte
        upsertBot({ ...currentBot }); // Create a new object to ensure reactivity
        // Don't call onSave() here - let the subscription in BotEditor handle the API call
        // onSave() is for manual saves and might interfere with auto-save
    }

    // Handle name changes separately - direct API call with immediate respawn
    function handleNameChange() {
        if (!currentBot || !currentBot.id || (!brick && !botApiService.isInitialized())) {
            return;
        }

        const newName = currentBot.name?.trim() || "";
        if (newName === lastSavedName) {
            return; // No change
        }

        // Clear any pending name save
        if (nameSaveTimeout) {
            clearTimeout(nameSaveTimeout);
        }

        // Debounce name save (wait 1 second after last keystroke)
        nameSaveTimeout = setTimeout(() => {
            nameSaveTimeout = null;
            flushNameSave();
        }, 1000);
    }

    /**
     * A name typed while a save was out is only compared with the name Orbit had acknowledged before it: typing B and then back
     * to A while B was on its way scheduled nothing, and Orbit kept B. When a save ends, what the page shows is compared with the
     * name Orbit has now, and saved if they differ.
     */
    function saveNewerNameLater(botId: string) {
        if (retired || currentBot?.id !== botId) return;
        if ((currentBot.name?.trim() || "") !== lastSavedName) handleNameChange();
    }

    function flushNameSave() {
        const botId = currentBot?.id;
        const newName = currentBot?.name?.trim() || "";
        if (brick) {
            if (!botId || newName === lastSavedName) return;
            // A Brick always has a name: a cleared one comes back as it was saved, and nothing is sent
            if (!newName) {
                if (currentBot && lastSavedName) currentBot = { ...currentBot, name: lastSavedName };
                return;
            }
            void saveBrick({ name: newName }).then((saved) => {
                if (currentBot?.id !== botId) return;
                if (saved) {
                    lastSavedName = newName;
                    saveNewerNameLater(botId);
                } else if ((currentBot.name?.trim() || "") === newName) {
                    // Only the name that failed goes back: one typed since stays, and saves in its turn
                    currentBot = { ...currentBot, name: lastSavedName || "" };
                }
            });
            return;
        }
        if (
            !currentBot ||
            !botId ||
            !botApiService.isInitialized() ||
            newName === lastSavedName ||
            !get(botPreviewsStore).has(botId)
        ) {
            return;
        }
        void (async () => {
            try {
                // Save name to API - this will trigger respawn on the server
                await botApiService.updateBot(botId, {
                    name: newName,
                });

                // The bot may have been deleted while the request was pending (the view can be gone by now):
                // upserting it would bring it back
                const latestPreview = get(botPreviewsStore).get(botId);
                if (!latestPreview) {
                    return;
                }

                // Update last saved name
                lastSavedName = newName;

                // Update store with the saved name. The server will have respawned the bot with the new name
                upsertBot({ ...latestPreview, name: newName });
                saveNewerNameLater(botId);
            } catch (error) {
                console.error("[BotDetailView] Failed to save bot name:", error);
                // Revert name on error: only the name that failed, a newer one typed since stays and is saved in its turn
                if (currentBot && currentBot.id === botId && (currentBot.name?.trim() || "") === newName) {
                    currentBot.name = lastSavedName || "";
                    currentBot = currentBot; // Trigger reactivity
                }
            }
        })();
    }

    function getTextureUrl(relativeUrl: string): string {
        if (relativeUrl.startsWith("http://") || relativeUrl.startsWith("https://")) {
            return relativeUrl;
        }
        return `${ABSOLUTE_PUSHER_URL}${relativeUrl}`;
    }

    // The bot's WOKA sheet, for the companion picker's room
    $: botSheetUrl = (() => {
        const id = currentBot?.characterTexture;
        if (!id || !$botWokaCatalogStore) return undefined;
        for (const collection of $botWokaCatalogStore.woka?.collections ?? []) {
            const texture = collection.textures.find((t) => t.id === id);
            if (texture) return getTextureUrl(texture.url);
        }
        return undefined;
    })();

    async function handleTextureSelect(textureId: string) {
        if (!currentBot) {
            console.warn("[BotDetailView] Cannot select texture: currentBot is null");
            return;
        }

        currentBot.characterTexture = textureId;
        currentBot.characterTextureIds = [textureId];
        editingTexture = false;

        // Update store immediately for UI reactivity
        upsertBot(currentBot);

        // Save to API immediately (no debounce for texture changes)
        if (currentBot.id && botApiService.isInitialized()) {
            try {
                // Save to Admin API
                await botApiService.updateBot(currentBot.id, {
                    characterTextureId: textureId,
                });

                // Despawn and respawn bot to apply texture change
                // Texture is set during spawn, so we need to respawn for it to take effect
                const despawnResult = await botApiService.despawnBot(currentBot.id);
                if (despawnResult.despawned) {
                    // Wait a brief moment before respawning
                    await new Promise<void>((resolve) => {
                        setTimeout(() => {
                            resolve();
                        }, 100);
                    });
                    const spawnResult = await botApiService.spawnBot(currentBot.id);
                    if (!spawnResult.spawned) {
                        console.warn("[BotDetailView] Failed to respawn bot after texture change:", spawnResult.reason);
                    }
                } else {
                    console.warn("[BotDetailView] Failed to despawn bot for texture change:", despawnResult.reason);
                }
            } catch (e) {
                console.error("[BotDetailView] Failed to save texture change:", e);
            }
        }

        // Also trigger the onSave callback for consistency
        onSave();
    }

    /**
     * The owner took parts of a template's update (game #2008): Orbit has them now, so the page shows them and counts them as
     * saved. A part the person is editing right now (it differs from what was saved) is theirs to keep.
     */
    async function takeFromTemplate(taken: UpdateField[]) {
        templateParts.add(taken);
        if (!(await templateParts.sync())) warningMessageStore.addWarningMessage($LL.chat.brick.templates.syncFailed());
    }

    /**
     * Parts taken from a template that this page has not read yet (Orbit could not be reached): until they are read, what the
     * person types in the line or the Personality is not saved over what Orbit now has (see flushBrickFields).
     */
    const templateParts = templateSync(
        async () => {
            const id = currentBot?.id;
            if (!id) throw new Error("No Brick is open");
            return { id, bot: await botApiService.getBot(id) };
        },
        (fresh, parts) => {
            // Another Brick's page is open now: what was read is not for it
            if (!currentBot || currentBot.id !== fresh.id) return;
            const after = brickAfterTemplate(currentBot, brickSaved, fresh.bot, parts);
            currentBot = after.bot;
            brickSaved = after.saved;
        }
    );

    /** A Brick's look, saved on the tap that picks it (no Save): true once Orbit has it. */
    async function pickBrickLook(textureId: string): Promise<boolean> {
        if (!currentBot) return false;
        const botId = currentBot.id;
        const saved = await saveBrick({ characterTextureId: textureId });
        if (saved && currentBot?.id === botId) {
            currentBot = { ...currentBot, characterTexture: textureId, characterTextureIds: [textureId] };
        }
        return saved;
    }

    /**
     * The companion that walks with the bot: picked (or cleared) on the page and saved right away. A companion
     * joins the bot when it connects, and the bot server respawns a running bot itself when the companion
     * changes, so nothing more is needed here.
     */
    async function handleCompanionSelect(companionTextureId: string | null) {
        if (!currentBot) return;
        editingCompanion = false;
        if ((currentBot.companionTextureId ?? null) === companionTextureId) return;

        currentBot = { ...currentBot, companionTextureId };
        if (brick) {
            // A Brick's companion is saved with its other parts, through its own route
            apply(currentBot);
            return;
        }
        upsertBot(currentBot);

        if (currentBot.id && botApiService.isInitialized()) {
            try {
                await botApiService.updateBot(currentBot.id, { companionTextureId });
            } catch (e) {
                console.error("[BotDetailView] Failed to save companion change:", e);
            }
        }
        onSave();
    }

    /**
     * What the Companion row says: the companion's name, None yet, or that this room's list lacks it. An ellipsis
     * holds the line while the room's list is still loading, so the row is never blank.
     */
    function companionBrief(
        id: string | null | undefined,
        catalog: typeof $botCompanionCatalogStore,
        text: typeof page.companion
    ): string {
        if (!id) return text.none();
        if (!catalog) return "…";
        return findCompanion(catalog, id)?.name ?? text.notHere();
    }
    $: companionLine = currentBot
        ? companionBrief(currentBot.companionTextureId, $botCompanionCatalogStore, page.companion)
        : "";

    // The count only matters when it moves: each move is one change that arrived in a chat
    $: if ($brickAnswersChanged > 0) void readAnswers();

    onMount(() => {
        void ensureBotWokaCatalog();
        void ensureBotCompanionCatalog();
    });

    /** A change from a group: switches and choices save right away, typing once it stops. */
    function apply(next: BotData, typing = false) {
        if (next.behaviorConfig?.answerLength !== currentBot?.behaviorConfig?.answerLength) answersRead++;
        currentBot = next;
        if (typing) {
            autoSave();
            return;
        }
        if (autoSaveTimeout) {
            clearTimeout(autoSaveTimeout);
            autoSaveTimeout = null;
        }
        flushAutoSave();
    }

    function rename(name: string) {
        if (!currentBot) return;
        currentBot = { ...currentBot, name };
        handleNameChange();
    }

    function editRoute() {
        flushPendingSaves();
        onLocate?.();
        startWaypointEditing();
    }

    function switchBrick(enabled: boolean) {
        if (!currentBot || switching) return;
        const botId = currentBot.id;
        const was = currentBot.enabled !== false;
        flushPendingSaves();
        switching = true;
        currentBot = { ...currentBot, enabled };
        saveBrick({ enabled })
            .then((saved) => {
                if (!saved && currentBot?.id === botId && currentBot.enabled === enabled) {
                    currentBot = { ...currentBot, enabled: was };
                }
            })
            .catch((error) => console.error(error))
            .finally(() => {
                switching = false;
            });
    }

    function switchOnOff(enabled: boolean) {
        if (brick) {
            switchBrick(enabled);
            return;
        }
        const target = currentBot ? get(botPreviewsStore).get(currentBot.id) : undefined;
        if (!currentBot || !target || switching) return;
        // Save edits first: the switch saves the bot as the store has it
        flushPendingSaves();
        switching = true;
        switchError = null;
        currentBot = { ...currentBot, enabled };
        setBotEnabled(get(botPreviewsStore).get(target.id) ?? target, enabled)
            .catch((e) => {
                console.error("[BotDetailView] Failed to turn the bot on or off:", e);
                if (currentBot?.id === target.id) {
                    currentBot = { ...currentBot, enabled: target.enabled };
                }
                switchError = e instanceof Error ? e.message : String(e);
            })
            .finally(() => {
                switching = false;
            });
    }

    $: page = $LL.mapEditor.edit.bots.page;
    /** The description grows with what it holds, so it reads as text rather than a box. */
    function autoHeight(node: HTMLTextAreaElement) {
        const fit = () => {
            node.style.height = "auto";
            node.style.height = `${node.scrollHeight}px`;
        };
        fit();
        node.addEventListener("input", fit);
        // The page can open while the panel is tucked away (the box is then off the page and measures 0), and the
        // panel can be resized: measure again whenever the box's width changes
        let width = node.clientWidth;
        const resizeObserver = new ResizeObserver(() => {
            if (node.clientWidth === width) return;
            width = node.clientWidth;
            fit();
        });
        resizeObserver.observe(node);
        return {
            update: fit,
            destroy: () => {
                node.removeEventListener("input", fit);
                resizeObserver.disconnect();
            },
        };
    }
</script>

<svelte:window on:keydown={handleTextureKeydown} />

{#if currentBot && editingTexture && brick}
    <BrickLookPicker
        look={currentBot.characterTexture || ""}
        name={currentBot.name || ""}
        onPick={pickBrickLook}
        onBack={() => (editingTexture = false)}
    />
{:else if currentBot && editingTexture}
    <BotWokaPicker
        selectedId={currentBot.characterTexture || ""}
        onSave={(textureId) => {
            if (textureId && textureId !== currentBot?.characterTexture) {
                void handleTextureSelect(textureId);
            } else {
                editingTexture = false;
            }
        }}
        onCancel={() => (editingTexture = false)}
    />
{:else if currentBot && editingCompanion}
    <BotCompanionPicker
        selectedId={currentBot.companionTextureId ?? null}
        botUrl={botSheetUrl}
        onSave={handleCompanionSelect}
        onCancel={() => (editingCompanion = false)}
    />
{:else if currentBot && addingRule}
    <BotRuleAdd
        botId={currentBot.id}
        onAdded={(rule) => {
            addingRule = false;
            editingRuleId = rule.id;
        }}
    />
{:else if currentBot && editingRuleId}
    <BotRuleScreen
        botId={currentBot.id}
        botName={currentBot.name}
        ruleId={editingRuleId}
        onClose={() => (editingRuleId = null)}
    />
{:else if currentBot && usageScreen}
    <BotUsageScreen bot={currentBot} screen={usageScreen} />
{:else if currentBot && toolsScreen?.kind === "server"}
    {@const serverId = toolsScreen.serverId}
    <BotToolsServerScreen
        bot={currentBot}
        {serverId}
        onOpenHeading={(heading) => (toolsScreen = { kind: "heading", serverId, heading })}
        onGone={() => (toolsScreen = null)}
    />
{:else if currentBot && toolsScreen?.kind === "heading"}
    <BotToolsHeadingScreen bot={currentBot} serverId={toolsScreen.serverId} heading={toolsScreen.heading} />
{:else if currentBot && toolsScreen?.kind === "approvals"}
    <BotToolsApprovalsScreen bot={currentBot} />
{:else if currentBot && editingAdvanced}
    <div class="bot-page" data-testid="bot-advanced">
        {#if brick}
            <TelemetryCard on={false} locked lockedHint={$LL.chat.brick.telemetryOff()} onChange={() => {}} />
        {:else if telemetryState?.data}
            <TelemetryCard
                on={telemetryState.data.on}
                locked={telemetryLocked}
                error={telemetryState.saveError}
                onChange={changeTelemetry}
            />
        {:else}
            <PageNote
                >{telemetryState?.status === "failed"
                    ? page.telemetry.loadFailed()
                    : page.telemetry.briefLoading()}</PageNote
            >
        {/if}
    </div>
{:else if currentBot}
    <div class="bot-page" data-testid="bot-page">
        <div class="bp-hd">
            {#if brick}
                <button
                    type="button"
                    class="bp-woka"
                    aria-label={page.changeLooks()}
                    title={page.changeLooks()}
                    data-testid="brick-look"
                    on:click={() => (editingTexture = true)}
                >
                    <slot name="look" look={currentBot.characterTexture || ""} />
                </button>
            {:else}
                <button
                    type="button"
                    class="bp-woka"
                    aria-label={page.changeLooks()}
                    title={page.changeLooks()}
                    data-testid="bot-change-looks"
                    on:click={() => (editingTexture = true)}
                >
                    {#if currentBot.characterTexture && $botWokaCatalogStore}
                        <WokaImage
                            selectedTextures={{ woka: currentBot.characterTexture }}
                            wokaData={$botWokaCatalogStore}
                            {getTextureUrl}
                            canvasSize={44}
                            direction={0}
                        />
                    {/if}
                </button>
            {/if}
            <div class="bp-hd-tx">
                <label class="bp-name-wrap">
                    <input
                        class="bp-name"
                        type="text"
                        value={currentBot.name ?? ""}
                        maxlength="64"
                        placeholder="Brick"
                        aria-label={page.about.name()}
                        data-testid="bot-name"
                        on:input={(e) => rename(e.currentTarget.value)}
                    />
                    <span class="bp-pen" aria-hidden="true"><IconPencil font-size="14" /></span>
                </label>
                <textarea
                    class="bp-desc"
                    rows="1"
                    value={currentBot.description ?? ""}
                    placeholder={page.about.descriptionPlaceholder()}
                    aria-label={page.about.description()}
                    data-testid="bot-description"
                    use:autoHeight
                    on:input={(e) => currentBot && apply({ ...currentBot, description: e.currentTarget.value }, true)}
                />
            </div>
            <PageSwitch
                checked={currentBot.enabled !== false}
                label={page.switchOn()}
                disabled={switching}
                testId="bot-switch"
                onChange={switchOnOff}
            />
        </div>
        {#if onLocate}
            <div class="bp-actions">
                <button type="button" class="bp-pill" data-testid="bot-locate" on:click={onLocate}>
                    <IconCurrentLocation font-size="16" />
                    {page.locate()}
                </button>
            </div>
        {/if}
        {#if brick}
            <!-- What a Brick says about visiting (game #2005): Bring along, or End visit, under its name -->
            <slot name="visit" />
        {/if}
        {#if switchError}
            <p class="bp-error" role="alert">{switchError}</p>
        {/if}
        {#if brickError}
            <p class="bp-error" role="alert" data-testid="brick-save-error">{brickError}</p>
        {/if}

        {#if brick && currentBot.id}
            <!-- A Brick made from a template says what it still needs and where it came from (game #2008) -->
            {#key currentBot.id}
                <BrickMadeFrom
                    brickId={currentBot.id}
                    name={currentBot.name || "Brick"}
                    onConnect={(label) => brick?.openApps?.(label)}
                    refreshKey={`${openGroup}:${computerOn}`}
                    onTaken={takeFromTemplate}
                    onOpenGroup={(id) => {
                        openGroup = id;
                        lastOpenGroup = id;
                    }}
                />
            {/key}
        {/if}

        <div class="bp-groups">
            {#if brick}
                <!-- A Brick's page, in the mock's order: Mind, Personality, Voice, Behavior, Computer, Memory, Files, Permissions
                     and Companion are here. Usage comes with its own issue; Apps (a row that opens its own screen) follow Computer; Template (#2008) is the last group before Advanced settings -->
                <MindGroup
                    bot={currentBot}
                    open={openGroup === "mind"}
                    onToggle={toggleGroup}
                    onChange={(next) => apply(next)}
                    onOptions={takeAiOptions}
                    brick
                />
                <VisionGroup
                    bot={currentBot}
                    {aiOptions}
                    open={openGroup === "vision"}
                    onToggle={toggleGroup}
                    onChange={(next) => apply(next)}
                />
                <SayGroup bot={currentBot} open={openGroup === "say"} onToggle={toggleGroup} onChange={apply} brick />
                <VoiceGroup bot={currentBot} open={openGroup === "voice"} onToggle={toggleGroup} brick />
                <BehaviorGroup
                    bot={currentBot}
                    open={openGroup === "behavior"}
                    onToggle={toggleGroup}
                    onChange={(next) => apply(next)}
                    onEditRoute={editRoute}
                    brick
                />
                <!-- Computer, then Memory and Files, before Permissions and Companion: the mock's order (its Computer, Goals and
                     tasks, Memory, Files come after Behavior and Apps) -->
                {#if currentBot?.id}
                    <ComputerGroup
                        brick={{ id: currentBot.id, name: currentBot.name || "Brick" }}
                        open={openGroup === "computer"}
                        onToggle={toggleGroup}
                    />
                {/if}
                <!-- The apps it can use: a row that opens the Brick's own Apps screen -->
                {#if currentBot?.id && brick.openBrickApps}
                    <BrickAppsRow botId={currentBot.id} onOpen={brick.openBrickApps} />
                {/if}
                <!-- What it keeps for its owner: goals, briefings, watches and reminders (game #2002), then what it
                     remembers about them and its files (game #2003) -->
                <!-- Keyed by the Brick: each reads its list once, so another Brick must start them over -->
                {#key currentBot.id}
                    <BrickGoalsGroup
                        botId={currentBot.id}
                        name={currentBot.name || "Brick"}
                        open={openGroup === "goals"}
                        onToggle={toggleGroup}
                        onOpenDid={brick?.openDid}
                    />
                    <BrickMemoryGroup
                        botId={currentBot.id}
                        name={currentBot.name || "Brick"}
                        open={openGroup === "memory"}
                        onToggle={toggleGroup}
                    />
                {/key}
                {#key currentBot.id}
                    <PageGroup
                        id="files"
                        icon={IconFolder}
                        title={$LL.chat.brick.files.title()}
                        brief={$LL.chat.drive.inDrive()}
                        link
                        onToggle={() => openDrive(currentBot?.id)}
                    />
                {/key}
                <PermissionsGroup
                    bot={currentBot}
                    open={openGroup === "access"}
                    onToggle={toggleGroup}
                    onOpenRule={() => {}}
                    onAdd={() => {}}
                    brick
                />
                <PageGroup
                    id="companion"
                    icon={IconPaw}
                    title={page.companion.title()}
                    brief={companionLine}
                    link
                    onToggle={() => (editingCompanion = true)}
                />
                <!-- Its website bubble and the chats from it (item 73), after Companion, as their mock places them -->
                {#if currentBot?.id && brick.openWebsite && brick.openVisitors}
                    {#key currentBot.id}
                        <BrickWebsiteRows
                            botId={currentBot.id}
                            name={currentBot.name || "Brick"}
                            enabled={currentBot.enabled !== false}
                            onOpenWebsite={brick.openWebsite}
                            onOpenChats={brick.openVisitors}
                        />
                    {/key}
                {/if}
                <!-- Share this Brick so other people can make their own from it (game #2008) -->
                {#if currentBot?.id}
                    {#key currentBot.id}
                        <BrickTemplateGroup
                            brickId={currentBot.id}
                            name={currentBot.name || "Brick"}
                            open={openGroup === "template"}
                            onToggle={toggleGroup}
                        />
                    {/key}
                {/if}
            {:else}
                {#if askedUsage && currentBot}
                    <MakerAskedCard name={currentBot.name || "Brick"} usage={askedUsage} onUseKey={openMind} />
                {/if}
                <UsageGroup
                    bot={currentBot}
                    open={openGroup === "usage"}
                    onToggle={toggleGroup}
                    onOpenScreen={(screen) => (usageScreen = screen)}
                />
                <MindGroup
                    bot={currentBot}
                    open={openGroup === "mind"}
                    onToggle={toggleGroup}
                    onChange={(next) => apply(next)}
                    onOptions={takeAiOptions}
                />
                <VisionGroup
                    bot={currentBot}
                    {aiOptions}
                    open={openGroup === "vision"}
                    onToggle={toggleGroup}
                    onChange={(next) => apply(next)}
                />
                <SayGroup bot={currentBot} open={openGroup === "say"} onToggle={toggleGroup} onChange={apply} />
                <VoiceGroup bot={currentBot} open={openGroup === "voice"} onToggle={toggleGroup} />
                <BehaviorGroup
                    bot={currentBot}
                    open={openGroup === "behavior"}
                    onToggle={toggleGroup}
                    onChange={(next) => apply(next)}
                    onEditRoute={editRoute}
                />
                <!-- Its list of tool servers belongs to one bot: another bot starts it over (no old bot's sign-in lines) -->
                {#key currentBot?.id}
                    <ToolsGroup
                        bot={currentBot}
                        open={openGroup === "tools"}
                        onToggle={toggleGroup}
                        onChange={(next) => apply(next)}
                        wide={!$mobileLayoutStore}
                        {onToolCount}
                        {aiOptions}
                        onOpenScreen={(screen) => (toolsScreen = screen)}
                    />
                {/key}
                {#if askLimit && currentBot}
                    <LimitSuggestion
                        name={currentBot.name || "Brick"}
                        onChoose={() => answerLimit(true)}
                        onKeep={() => answerLimit(false)}
                    />
                {/if}
                <PermissionsGroup
                    bot={currentBot}
                    open={openGroup === "access"}
                    onToggle={toggleGroup}
                    onOpenRule={(rule) => (editingRuleId = rule.id)}
                    onAdd={() => (addingRule = true)}
                />
                <!-- An extra, after the bot's own parts: the pet that walks with it -->
                <PageGroup
                    id="companion"
                    icon={IconPaw}
                    title={page.companion.title()}
                    brief={companionLine}
                    link
                    onToggle={() => (editingCompanion = true)}
                />
            {/if}
            <!-- Settings most owners never need, on a screen of their own -->
            <PageGroup
                id="advanced"
                icon={IconAdjustmentsHorizontal}
                title={page.telemetry.title()}
                brief={advancedBrief}
                link
                onToggle={() => (editingAdvanced = true)}
            />
        </div>
        <BotFooter bot={currentBot} {onDelete} {brick} {deleting} />
    </div>
{/if}

<style>
    .bot-page {
        display: flex;
        flex-direction: column;
        gap: 10px;
        color: #fff;
    }
    .bp-hd {
        display: flex;
        align-items: flex-start;
        gap: 10px;
    }
    /* The WOKA in a circle, as in the people list and the join screens: tap it to change how the bot looks */
    .bp-woka {
        display: grid;
        place-items: center;
        flex: none;
        width: 56px;
        height: 56px;
        margin: 0;
        padding: 0;
        border: 0;
        position: relative;
        border-radius: 50%;
        background: radial-gradient(
            circle at 50% 42%,
            rgba(134, 41, 252, 0.35),
            rgba(65, 86, 246, 0.12) 58%,
            rgba(255, 255, 255, 0.03) 72%
        );
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.28);
        cursor: pointer;
    }
    @media (hover: hover) {
        .bp-woka:hover {
            box-shadow: inset 0 0 0 2px rgba(196, 181, 253, 0.7);
        }
    }
    .bp-woka:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .bp-hd-tx {
        flex: 1;
        min-width: 0;
    }
    /* The name is the title, and typing on it renames the bot: no box until it has focus */
    .bp-name-wrap {
        display: flex;
        align-items: center;
        gap: 4px;
        min-height: 44px;
        margin: 0 0 1px -6px;
        padding: 1px 6px;
        border-radius: 8px;
        cursor: text;
    }
    .bp-name-wrap:focus-within {
        background: rgba(0, 0, 0, 0.25);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.6);
    }
    .bp-name {
        flex: 1;
        min-width: 0;
        width: 100%;
        margin: 0;
        padding: 0;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 18px;
        font-weight: 650;
        letter-spacing: -0.01em;
        line-height: 1.25;
        color: #fff;
        outline: none;
        text-overflow: ellipsis;
    }
    /* The box around the name is the purple one above: no second (blue) focus ring from the page's form styles */
    .bp-name:focus {
        box-shadow: none;
    }
    .bp-pen {
        flex: none;
        color: rgba(255, 255, 255, 0.5);
    }
    .bp-name-wrap:focus-within .bp-pen {
        display: none;
    }
    /* What the bot is for, under its name, edited in place */
    .bp-desc {
        display: block;
        /* One line at least, so it never shows clipped, even when it was measured off the page */
        min-height: calc(13.5px * 1.45 + 12px);
        width: calc(100% + 8px);
        margin: -6px 0 0 -8px;
        padding: 6px 8px;
        border: 0;
        border-radius: 10px;
        background: transparent;
        font: inherit;
        font-size: 13.5px;
        line-height: 1.45;
        color: rgba(244, 242, 250, 0.82);
        resize: none;
        overflow: hidden;
        outline: none;
    }
    .bp-desc::placeholder {
        color: rgba(244, 242, 250, 0.42);
    }
    @media (hover: hover) {
        .bp-desc:hover {
            background: rgba(255, 255, 255, 0.04);
        }
    }
    .bp-desc:focus {
        background: rgba(0, 0, 0, 0.25);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.6);
    }
    /* Under the name, lined up with it */
    .bp-actions {
        display: flex;
        gap: 8px;
        padding-left: 66px;
    }
    .bp-error {
        margin: 0;
        font-size: 12.5px;
        color: #ff8a7a;
    }
    .bp-groups {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .bp-pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 40px;
        padding: 0 18px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        color: #fff;
        cursor: pointer;
    }
    @media (hover: hover) {
        .bp-pill:hover {
            background: rgba(255, 255, 255, 0.14);
        }
    }
</style>
