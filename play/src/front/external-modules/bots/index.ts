import { get, writable } from "svelte/store";
import type { SvelteComponent } from "svelte";
import { CardAnswers, CARD_ANSWER_KEPT_MS } from "../../Components/ActionsMenu/cardAnswers";
import type { ExtensionModule, ExtensionModuleOptions } from "../../ExternalModule/ExtensionModule";
import { localUserStore } from "../../Connection/LocalUserStore";
import { mapEditorActivated, userIsConnected } from "../../Stores/MenuStore";
import { mapEditorModeStore, mapEditorVisibilityStore, mapEditorSelectedToolStore } from "../../Stores/MapEditorStore";
import { editHintSeenStore, registerEditTool } from "../../Stores/EditModeStore";
import LL from "../../../i18n/i18n-svelte";
import { EditorToolName } from "../../Phaser/Game/MapEditor/MapEditorModeManager";
import { gameManager } from "../../Phaser/Game/GameManager";
import { wokaMenuStore, type WokaMenuData, type WokaMenuAction } from "../../Stores/WokaMenuStore";
import { warningMessageStore } from "../../Stores/ErrorStore";
import { refreshThisDeviceOnce } from "../../Notification/Push/PushDevice";
import { provideOwnPosition } from "../../Chat/Bricks/BrickVisitStore";
import { provideBrickLocator } from "../../Chat/Bricks/BrickHomeStore";
import { addTemplateAction } from "../../Chat/Bricks/Templates/TemplateCardAction";
import { getBotServerUrl } from "./services/BotServerUrl";
import { botApiService } from "./services/BotApiService";
import { summonFailureLine, type SummonFailure } from "./services/summonFailure";
import { destroyBotEditorTool } from "./phaser/BotEditorTool";
import { waitForPlace } from "./waitForPlace";
import { IconMapPin, IconRobot } from "@wa-icons";

const BOT_EDITOR_TOOL_NAME = "BotEditor" as EditorToolName;
let botEditorOpen = false;
let lastRoomIdWhenEditorWasOpen: string | null = null; // Track roomId when editor was last open
let pendingRoomChangeReload = false; // Flag to indicate we need to reload after component mounts
let wasBotEditorSelectedBeforeDestroy = false; // Track if BotEditor was selected before destroy()
let unsubscribeUserConnected: (() => void) | null = null;
let unsubscribeMapEditor: (() => void) | null = null;
let unsubscribeMapEditorVisibility: (() => void) | null = null;
let unsubscribeSelectedTool: (() => void) | null = null;
let summonStartTimeout: ReturnType<typeof setTimeout> | null = null;
let summonInitTimeout: ReturnType<typeof setTimeout> | null = null;
let summonRoomEnterTimeout: ReturnType<typeof setTimeout> | null = null;
let summonFallbackTimeout: ReturnType<typeof setTimeout> | null = null;
let summonRetryInterval: ReturnType<typeof setInterval> | null = null;
let summonRefreshInterval: ReturnType<typeof setInterval> | null = null;
// Lifecycle generation: bumped in destroy() so delayed setupBotEditor callbacks
// scheduled before a navigation can never run against the previous room's state.
let botEditorLifecycle = 0;

// Exposed for UI (e.g. the Tools menu): true once the bot module is initialized
export const botEditorAvailableStore = writable(false);

/**
 * Open the bot editor from an external UI entry point (e.g. the Tools menu).
 * No-op with a warning if the bot module hasn't been initialized for this world.
 *
 * The bot editor is a tool inside the map editor mode's sidebar, so if the map
 * editor mode isn't active yet we activate it first (same as the "Map editor"
 * menu button) and wait for the sidebar to be in the DOM before opening — the
 * module's own retry pattern, since the sidebar renders asynchronously.
 */
export function openBotEditorFromMenu(): void {
    if (!_extensionOptions) {
        console.warn("[Bot Extension] Bot editor requested from menu but module is not initialized");
        return;
    }

    // The bot editor is a tool inside the map editor mode's sidebar. If the mode
    // isn't active yet, activate it (same as the "Map editor" menu button) and
    // wait for the sidebar to be in the DOM before opening — the module's own
    // retry pattern, since the sidebar renders asynchronously.
    if (!get(mapEditorModeStore)) {
        mapEditorModeStore.switchMode(true);
    }

    // openBotEditor() selects the bot editor tool straight away and injectBotEditorComponent() waits for the
    // sidebar itself, so only the permission needs to be in place. Opening before the sidebar renders means
    // it renders with the bot editor selected, instead of flashing the entity editor for a poll interval.
    const sidebarReady = () => get(mapEditorActivated);

    if (sidebarReady()) {
        openBotEditor();
        return;
    }

    // Single polling chain with a wall-clock deadline. A shared counter across
    // concurrent chains would burn the retry budget ~3x faster than intended
    // (and leftover chains could re-open the editor after a success).
    const deadline = Date.now() + 6000; // ~20 × 300ms polling budget
    // Capture the lifecycle generation: if the extension is destroyed while we
    // poll (room navigation), the chain must die. Without this, a stale poll
    // started in the previous room would call openBotEditor() the moment the
    // new room's sidebar renders — opening the editor without user intent.
    const lifecycle = botEditorLifecycle;
    const tryOpen = () => {
        if (lifecycle !== botEditorLifecycle) return; // stale — destroyed mid-poll
        if (sidebarReady()) {
            openBotEditor();
        } else if (Date.now() < deadline) {
            setTimeout(tryOpen, 300);
        } else {
            console.warn("[Bot Extension] Bot editor: map editing never became available for this room");
        }
    };
    tryOpen();
}

/**
 * Open one bot's page in the bot editor, for "Use my AI key" on the reply limit card (#1159). The editor loads this
 * room's bots as it opens; the bot is picked once that load is done, or the editor stays on its list.
 */
export function openBotPage(botId: string): void {
    openBotEditorFromMenu();
    const lifecycle = botEditorLifecycle;
    const deadline = Date.now() + 8000;
    void import("./stores/BotEditorStore").then(({ selectBotWhenLoaded }) => {
        selectBotWhenLoaded(
            botId,
            () => botEditorComponentInstance !== null,
            () => lifecycle === botEditorLifecycle,
            deadline
        );
    });
}

let _extensionOptions: ExtensionModuleOptions | null = null;
let unregisterEditTool: (() => void) | undefined;
let unsubscribeSelectedToolBridge: (() => void) | undefined;
let toolButtonElement: HTMLElement | null = null;
let sidebarContentElement: HTMLElement | null = null;
// Svelte component instance. Removing its DOM element does not destroy it: its store subscriptions (and the auto-save
// they trigger) keep running until $destroy() is called, so every path that drops the instance goes through
// destroyBotEditorComponentInstance()
let botEditorComponentInstance: SvelteComponent | null = null;

function destroyBotEditorComponentInstance() {
    if (!botEditorComponentInstance) {
        return;
    }
    try {
        botEditorComponentInstance.$destroy();
    } catch (e) {
        console.warn("Error destroying bot editor component:", e);
    }
    botEditorComponentInstance = null;
}
let buttonClickHandler: ((e: Event) => void) | null = null;

// Function to open the bot editor in sidebar
function openBotEditor() {
    // If bot editor is already open and sidebar is visible, don't reopen
    if (botEditorOpen && get(mapEditorVisibilityStore)) {
        return;
    }

    // If sidebar is collapsed, we need to reopen it
    const wasCollapsed = !get(mapEditorVisibilityStore);

    // Check if room changed since editor was last open
    const currentRoomId = _extensionOptions?.roomId || botApiService.getRoomId();
    const previousRoomId = lastRoomIdWhenEditorWasOpen;
    const roomChanged = previousRoomId !== null && currentRoomId !== null && previousRoomId !== currentRoomId;

    if (roomChanged) {
        console.log(
            `[Bot Extension] Bot editor opened after room change (${previousRoomId} -> ${currentRoomId}), will trigger reload`
        );
        pendingRoomChangeReload = true;
    }

    botEditorOpen = true;
    lastRoomIdWhenEditorWasOpen = currentRoomId;
    // Bots is now the picked tool, whichever way it was opened (rail, menu, a bot on the map), so the phone's
    // "Pick a tool on the right" hint has done its job, as it has after picking Objects or Areas
    editHintSeenStore.set(true);

    mapEditorVisibilityStore.set(true);

    // Clear the active tool in MapEditorModeManager first to ensure clean state
    // This prevents issues when switching back to the previous tool
    try {
        const scene = gameManager.getCurrentGameScene();
        if (scene) {
            const mapEditorModeManager = scene.getMapEditorModeManager();
            // Clear the active tool so switching to any tool (including the previous one) works
            mapEditorModeManager.equipTool(undefined);
        }
    } catch (e) {
        console.warn("Could not clear map editor tool:", e);
    }

    // Set the selected tool to our custom BotEditor tool name
    // We use a type assertion since BotEditor isn't in the enum, but the store accepts it at runtime
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mapEditorSelectedToolStore.set(BOT_EDITOR_TOOL_NAME as any);

    // Try to inject the component into the sidebar
    // If it was collapsed, the component might have been removed, so we need to re-inject
    // Always try to inject - injectBotEditorComponent will check if it's already there
    if (wasCollapsed) {
        // Use a small delay to ensure the sidebar is visible before injecting
        setTimeout(() => {
            injectBotEditorComponent();
        }, 150);
    } else {
        injectBotEditorComponent();
    }
}

// Function to close the bot editor
function closeBotEditor() {
    if (!botEditorOpen) return;

    botEditorOpen = false;
    removeBotEditorComponent();

    // Only switch to EntityEditor if BotEditor is still selected (user didn't select another tool)
    const currentTool = get(mapEditorSelectedToolStore);
    if (currentTool === BOT_EDITOR_TOOL_NAME) {
        mapEditorSelectedToolStore.set(EditorToolName.EntityEditor);
    }
}

// The bot page lives in a container of its own, created and mounted as soon as the editor opens. The Phaser tool is
// then active and the bots are on the map (to drag, or tap for their page) even while the panel is tucked away, as
// it is when edit mode opens on a phone (on the whole map) or while a bot is being placed. The container is
// put into the panel's sidebar whenever the panel is there and parked off the page when it is not, so the page keeps
// its state (and the tool its previews) across the panel coming and going.
let botEditorContainer: HTMLElement | null = null;

function injectBotEditorComponent() {
    if (get(mapEditorSelectedToolStore) !== BOT_EDITOR_TOOL_NAME) {
        return;
    }

    if (!botEditorContainer) {
        const container = document.createElement("div");
        container.id = "bot-editor-container";
        container.className = "bot-editor-wrapper";
        // Below the panel's absolutely positioned header buttons
        container.style.pointerEvents = "auto";
        container.style.position = "relative";
        container.style.zIndex = "0";
        container.style.height = "100%";
        container.style.display = "flex";
        container.style.flexDirection = "column";
        container.style.minHeight = "0";
        botEditorContainer = container;

        void import("./BotEditor.svelte")
            .then((module) => {
                // The editor may have closed while the module loaded. Mounting into a dropped container would leave
                // an instance nothing can reach to destroy.
                if (botEditorContainer !== container || botEditorComponentInstance) {
                    return;
                }
                botEditorComponentInstance = new module.default({
                    target: container,
                    props: {},
                });

                // If we detected a room change when opening, trigger reload now that component is mounted
                if (pendingRoomChangeReload) {
                    console.log("[Bot Extension] Component mounted, triggering reload for pending room change");
                    pendingRoomChangeReload = false;
                    setTimeout(() => {
                        void import("./stores/BotEditorStore").then(({ roomChangeTriggerStore }) => {
                            console.log(
                                "[Bot Extension] Triggering bot list reload after room change (component mounted)"
                            );
                            roomChangeTriggerStore.update((n) => n + 1);
                        });
                    }, 100);
                }
            })
            .catch((error) => {
                console.error("Failed to load BotEditor component:", error);
            });
    }

    attachBotEditorContainer();
}

// Puts the bot page's container into the panel's sidebar (".sidebar" inside "#map-editor-right") when the panel is
// showing. The panel renders a moment after its store changes, so this retries briefly; while the panel is tucked
// away there is nothing to attach to, and the visibility subscription calls again when it comes back.
function attachBotEditorContainer(attempt = 0) {
    const container = botEditorContainer;
    if (!container || get(mapEditorSelectedToolStore) !== BOT_EDITOR_TOOL_NAME || !get(mapEditorVisibilityStore)) {
        return;
    }

    const sidebar = document.querySelector("#map-editor-right .sidebar");
    if (!(sidebar instanceof HTMLElement)) {
        if (attempt < 30) {
            setTimeout(() => attachBotEditorContainer(attempt + 1), 100);
        }
        return;
    }
    if (container.parentElement === sidebar) {
        return;
    }

    sidebarContentElement = sidebar;

    // Ensure header buttons have proper z-index to be clickable
    // They're already absolutely positioned, so just ensure z-index is high enough
    const headerButtons = sidebar.querySelector(".flex.flex-row.justify-end");
    if (headerButtons instanceof HTMLElement) {
        const currentZIndex = window.getComputedStyle(headerButtons).zIndex;
        if (!currentZIndex || currentZIndex === "auto") {
            headerButtons.style.zIndex = "10"; // Ensure header buttons are above bot editor content
        }
    }

    // Hide existing conditional content (EntityEditor, AreaEditor, etc.)
    const conditionalContent = sidebar.querySelectorAll(":scope > *:not(.flex.flex-row.justify-end)");
    conditionalContent.forEach((el) => {
        // The panel's title row stays: the bot page puts its back circle there
        if (el instanceof HTMLElement && el.id !== "bot-editor-container" && !el.classList.contains("em-head")) {
            el.style.display = "none";
        }
    });

    // Insert after header buttons (moving the container out of a previous, since unmounted, sidebar if need be)
    if (headerButtons && headerButtons.nextSibling) {
        sidebar.insertBefore(container, headerButtons.nextSibling);
    } else {
        sidebar.appendChild(container);
    }
}

// Function to remove BotEditor component from sidebar
function removeBotEditorComponent() {
    // Deactivate Phaser tool first (this will clean up all bot previews)
    try {
        destroyBotEditorTool();
    } catch (e) {
        console.warn("Error deactivating bot editor tool:", e);
    }

    // Drop the container, wherever it is (in the sidebar, in an unmounted one, or parked)
    const container = botEditorContainer;
    botEditorContainer = null;
    if (container?.parentElement) {
        try {
            container.parentElement.removeChild(container);
        } catch (e) {
            console.warn("Error removing bot editor container:", e);
        }
    }

    // Removing the DOM element doesn't run the component's onDestroy, so destroy it explicitly
    destroyBotEditorComponentInstance();

    // Show conditional content again - ensure all content is visible
    if (sidebarContentElement) {
        const conditionalContent = sidebarContentElement.querySelectorAll(":scope > *");
        conditionalContent.forEach((el) => {
            if (el instanceof HTMLElement && el.id !== "bot-editor-container") {
                // Remove any inline styles we may have set
                el.style.removeProperty("display");
            }
        });
    }
}

// Function to inject bot editor tool button into map editor sidebar
function injectBotEditorTool(sidebar: HTMLElement, options: ExtensionModuleOptions) {
    // Find the tools container - it's the div with classes: p-2 bg-contrast/80 rounded-2xl flex flex-col gap-2 backdrop-blur-md
    // This is inside .side-bar-container > .side-bar > div (after .close-window)
    const toolsContainerElement = sidebar.querySelector(
        "div.p-2.bg-contrast\\/80.rounded-2xl.flex.flex-col.gap-2.backdrop-blur-md"
    );
    let toolsContainer: HTMLElement | null =
        toolsContainerElement instanceof HTMLElement ? toolsContainerElement : null;

    if (!toolsContainer) {
        // Try finding by walking the DOM - find the div after .close-window
        const closeWindow = sidebar.querySelector(".close-window");
        if (closeWindow && closeWindow.parentElement) {
            const siblings = Array.from(closeWindow.parentElement.children);
            const closeIndex = siblings.indexOf(closeWindow);
            if (closeIndex >= 0 && closeIndex < siblings.length - 1) {
                const nextSibling = siblings[closeIndex + 1];
                if (
                    nextSibling instanceof HTMLElement &&
                    nextSibling.classList.contains("flex") &&
                    nextSibling.classList.contains("flex-col") &&
                    nextSibling.classList.contains("gap-2")
                ) {
                    toolsContainer = nextSibling;
                }
            }
        }
    }

    if (!toolsContainer) {
        // Last resort: find any div with flex flex-col gap-2 inside sidebar
        toolsContainer = Array.from(sidebar.querySelectorAll("div")).find(
            (el) =>
                el.classList.contains("flex") &&
                el.classList.contains("flex-col") &&
                el.classList.contains("gap-2") &&
                el.classList.contains("backdrop-blur-md")
        ) as HTMLElement | null;
    }

    if (!toolsContainer) {
        console.warn("Bot editor: Could not find map editor tools container", sidebar);
        return;
    }

    // Check if button already exists in DOM - if it does, ensure subscription is set up
    // Also check if toolButtonElement reference is stale (element removed from DOM)
    const existingButton = toolsContainer.querySelector("#bot-editor-tool-btn");
    if (existingButton && existingButton.isConnected) {
        toolButtonElement = existingButton as HTMLElement;
        const button = existingButton.querySelector("button");

        // Re-attach click handler if needed
        if (button) {
            if (buttonClickHandler) {
                button.removeEventListener("click", buttonClickHandler);
            }
            buttonClickHandler = (e: Event) => {
                e.preventDefault();
                openBotEditor();
            };
            button.addEventListener("click", buttonClickHandler);
        }

        // Re-setup subscription if it doesn't exist
        if (!unsubscribeSelectedTool && button) {
            const updateButtonState = () => {
                const selectedTool = get(mapEditorSelectedToolStore);
                if (selectedTool === BOT_EDITOR_TOOL_NAME) {
                    button.classList.remove("hover:bg-white/10");
                    button.classList.add("bg-secondary");
                    button.classList.add("active");
                } else {
                    button.classList.remove("bg-secondary");
                    button.classList.remove("active");
                    button.classList.add("hover:bg-white/10");
                }
            };

            updateButtonState();
            unsubscribeSelectedTool = mapEditorSelectedToolStore.subscribe((selectedTool) => {
                updateButtonState();

                if (selectedTool === BOT_EDITOR_TOOL_NAME && !botEditorOpen) {
                    openBotEditor();
                    return;
                }

                if (selectedTool !== BOT_EDITOR_TOOL_NAME && botEditorOpen) {
                    botEditorOpen = false;
                    removeBotEditorComponent();
                }
            });
        }
        return;
    }

    // Import icon dynamically - we'll use IconUser from @wa-icons
    // For now, create a simple button structure that matches the other tools
    const toolButton = document.createElement("div");
    toolButton.id = "bot-editor-tool-btn";
    toolButton.className = "tool-button relative";

    // Create button element
    const button = document.createElement("button");
    button.className = "peer p-3 aspect-square w-12 rounded hover:bg-white/10";
    button.id = "BotEditor";
    button.type = "button";
    button.title = "Brick Editor";

    // Create robot icon SVG
    const iconSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    iconSvg.setAttribute("viewBox", "0 0 24 24");
    iconSvg.setAttribute("fill", "none");
    iconSvg.setAttribute("stroke", "currentColor");
    iconSvg.setAttribute("stroke-width", "1.5");
    iconSvg.setAttribute("stroke-linecap", "round");
    iconSvg.setAttribute("stroke-linejoin", "round");
    iconSvg.style.fontSize = "22px";
    iconSvg.style.width = "22px";
    iconSvg.style.height = "22px";

    // Robot icon - antenna, head, eyes, body, and control panel
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");

    // Antenna
    const antenna = document.createElementNS("http://www.w3.org/2000/svg", "line");
    antenna.setAttribute("x1", "12");
    antenna.setAttribute("y1", "2");
    antenna.setAttribute("x2", "12");
    antenna.setAttribute("y2", "4");
    g.appendChild(antenna);

    const antennaDot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    antennaDot.setAttribute("cx", "12");
    antennaDot.setAttribute("cy", "2");
    antennaDot.setAttribute("r", "1");
    antennaDot.setAttribute("fill", "currentColor");
    g.appendChild(antennaDot);

    // Head (rounded rectangle)
    const head = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    head.setAttribute("x", "6");
    head.setAttribute("y", "4");
    head.setAttribute("width", "12");
    head.setAttribute("height", "8");
    head.setAttribute("rx", "1");
    g.appendChild(head);

    // Eyes
    const eye1 = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    eye1.setAttribute("cx", "9");
    eye1.setAttribute("cy", "7.5");
    eye1.setAttribute("r", "1");
    eye1.setAttribute("fill", "currentColor");
    g.appendChild(eye1);

    const eye2 = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    eye2.setAttribute("cx", "15");
    eye2.setAttribute("cy", "7.5");
    eye2.setAttribute("r", "1");
    eye2.setAttribute("fill", "currentColor");
    g.appendChild(eye2);

    // Body
    const body = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    body.setAttribute("x", "7");
    body.setAttribute("y", "13");
    body.setAttribute("width", "10");
    body.setAttribute("height", "8");
    body.setAttribute("rx", "1");
    g.appendChild(body);

    // Control panel buttons
    const button1 = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    button1.setAttribute("cx", "9.5");
    button1.setAttribute("cy", "16.5");
    button1.setAttribute("r", "0.8");
    button1.setAttribute("fill", "currentColor");
    g.appendChild(button1);

    const button2 = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    button2.setAttribute("cx", "12");
    button2.setAttribute("cy", "16.5");
    button2.setAttribute("r", "0.8");
    button2.setAttribute("fill", "currentColor");
    g.appendChild(button2);

    const button3 = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    button3.setAttribute("cx", "14.5");
    button3.setAttribute("cy", "16.5");
    button3.setAttribute("r", "0.8");
    button3.setAttribute("fill", "currentColor");
    g.appendChild(button3);

    iconSvg.appendChild(g);
    button.appendChild(iconSvg);

    // Create tooltip
    const tooltip = document.createElement("div");
    tooltip.className =
        "bg-contrast/90 backdrop-blur-xl text-white tooltip absolute text-nowrap p-2 invisible opacity-0 transition-all peer-hover:visible peer-hover:opacity-100 rounded top-1/2 -translate-y-1/2 right-[130%]";
    tooltip.textContent = "Brick Editor";

    toolButton.appendChild(button);
    toolButton.appendChild(tooltip);

    // Add click handler
    buttonClickHandler = (e: Event) => {
        e.preventDefault();
        openBotEditor();
    };
    button.addEventListener("click", buttonClickHandler);

    // Subscribe to mapEditorSelectedToolStore to update button appearance
    const updateButtonState = () => {
        const selectedTool = get(mapEditorSelectedToolStore);
        if (selectedTool === BOT_EDITOR_TOOL_NAME) {
            button.classList.remove("hover:bg-white/10");
            button.classList.add("bg-secondary");
            button.classList.add("active");
        } else {
            button.classList.remove("bg-secondary");
            button.classList.remove("active");
            button.classList.add("hover:bg-white/10");
        }
    };

    // Initial state
    updateButtonState();

    // Subscribe to store changes
    unsubscribeSelectedTool = mapEditorSelectedToolStore.subscribe((selectedTool) => {
        updateButtonState();

        // If BotEditor is selected, open it
        if (selectedTool === BOT_EDITOR_TOOL_NAME && !botEditorOpen) {
            openBotEditor();
            return; // Don't process closing logic if we're opening
        }

        // If another tool is selected and bot editor is open, close it
        // Do this after checking for BotEditor to avoid race conditions
        if (selectedTool !== BOT_EDITOR_TOOL_NAME && botEditorOpen) {
            // Close the bot editor UI immediately
            botEditorOpen = false;
            removeBotEditorComponent();
            // Don't modify the store - the new tool has already set it
        }
    });

    // Insert into tools container
    toolsContainer.appendChild(toolButton);
    toolButtonElement = toolButton;
}

// Function to remove bot editor tool button
function removeBotEditorTool() {
    // Unsubscribe from store
    if (unsubscribeSelectedTool) {
        unsubscribeSelectedTool();
        unsubscribeSelectedTool = null;
    }

    if (toolButtonElement) {
        // Remove event listener if it exists
        const button = toolButtonElement.querySelector("button");
        if (button && buttonClickHandler) {
            button.removeEventListener("click", buttonClickHandler);
            buttonClickHandler = null;
        }
        if (toolButtonElement.parentElement) {
            toolButtonElement.parentElement.removeChild(toolButtonElement);
        }
        toolButtonElement = null;
    }
}

// Function to set up the bot editor (called after user is connected)
function setupBotEditor(options: ExtensionModuleOptions) {
    // Check if user is authenticated
    if (!localUserStore.isLogged()) {
        console.log("Bot editor: User not authenticated");
        return;
    }

    // Store options for cleanup
    _extensionOptions = options;

    // Initialize API service (only when bot editor is actually being set up)
    // Note: Room enter notification is handled separately in initializeBotEditor
    // for all users, not just authenticated ones
    try {
        // Derive bot-server URL from current location (same domain, different subdomain)
        // Replace 'play' with 'bot-server' in the hostname, or use current origin if no subdomain
        const botServerUrl = getBotServerUrl();
        const roomIdChanged = botApiService.initialize(
            options.userAccessToken,
            options.adminUrl,
            options.roomId,
            botServerUrl
        );
        // Orbit can be reached now: a browser that already allows notifications is saved there again, and this tab
        // tells Orbit while it is in front, so what is seen here sends no notification (#863).
        refreshThisDeviceOnce();
        if (localUserStore.isLogged()) {
            import("../../Notification/Push/PushActivity")
                .then(({ startPushActivity }) => startPushActivity())
                .catch((error) => console.warn("Notifications: could not start reporting this tab", error));
        }

        // If room changed and bot editor is open, trigger a reload
        if (roomIdChanged && botEditorOpen) {
            // Import dynamically to avoid circular dependency
            void import("./stores/BotEditorStore").then(({ roomChangeTriggerStore }) => {
                roomChangeTriggerStore.update((n) => n + 1);
            });
        }

        // The bot editor becomes available only after setup succeeds for an
        // authenticated user (init sets the store from here, not earlier).
        botEditorAvailableStore.set(true);
    } catch (e) {
        console.warn("[Bot Editor] Failed to initialize API service:", e);
    }

    // Helper function to try injecting the bot editor tool
    const tryInjectBotTool = () => {
        const sidebar = document.querySelector(".side-bar-container") as HTMLElement;
        // The edit rail lists Bots itself (registerEditTool below): there is no button to add to it
        if (sidebar?.matches('[data-testid="edit-rail"]')) return true;
        if (sidebar && localUserStore.isLogged()) {
            injectBotEditorTool(sidebar, options);
            return true;
        }
        return false;
    };

    // Subscribe to map editor activation
    unsubscribeMapEditor = mapEditorActivated.subscribe((activated) => {
        if (activated) {
            // Map editor is active, try to inject tool button
            // Use a retry mechanism since the sidebar might not be in DOM yet
            let retries = 0;
            const maxRetries = 20; // Increased retries
            const retryInterval = 300;

            const tryInject = () => {
                // Always try to inject - injectBotEditorTool will handle if button already exists
                if (!tryInjectBotTool()) {
                    retries++;
                    if (retries < maxRetries) {
                        setTimeout(tryInject, retryInterval);
                    } else {
                        console.warn("Bot editor: Could not find sidebar container after", maxRetries, "retries");
                    }
                }
            };

            // Start trying immediately and also after delays
            tryInject();
            setTimeout(tryInject, 500);
            setTimeout(tryInject, 1000);
        } else {
            // Map editor is inactive, close bot editor and remove tool button
            closeBotEditor();
            removeBotEditorTool();
        }
    });

    // The room editor's rail draws the "Bots" tool itself from the editor's tool registry, so no button has to be
    // found in the DOM. Opening and closing follow the selected tool: picking "Bots" opens the editor, picking any
    // other tool closes it. (The DOM injection above stays for the old sidebar, where it finds nothing new to do.)
    unregisterEditTool?.();
    unregisterEditTool = registerEditTool({
        id: BOT_EDITOR_TOOL_NAME,
        label: get(LL).mapEditor.edit.tools.bots(),
        subtitle: get(LL).mapEditor.edit.bots.subtitle(),
        icon: IconRobot,
        onSelect: () => openBotEditorFromMenu(),
    });
    unsubscribeSelectedToolBridge?.();
    unsubscribeSelectedToolBridge = mapEditorSelectedToolStore.subscribe((selectedTool) => {
        if (selectedTool === BOT_EDITOR_TOOL_NAME && !botEditorOpen && get(mapEditorActivated)) {
            openBotEditor();
            return;
        }
        if (selectedTool !== BOT_EDITOR_TOOL_NAME && botEditorOpen) {
            botEditorOpen = false;
            removeBotEditorComponent();
        }
    });

    // Also subscribe to map editor visibility changes (sidebar might appear/disappear)
    unsubscribeMapEditorVisibility = mapEditorVisibilityStore.subscribe((visible) => {
        // When visibility changes
        if (get(mapEditorActivated) && localUserStore.isLogged()) {
            if (visible) {
                // Sidebar is now visible - try to inject button if needed
                setTimeout(() => {
                    tryInjectBotTool();
                }, 300);

                // If bot editor is selected and was open, put its page back in the panel straight away (the attach
                // waits for the panel to render), so the panel coming back never shows empty
                if (get(mapEditorSelectedToolStore) === BOT_EDITOR_TOOL_NAME && botEditorOpen) {
                    injectBotEditorComponent();
                }
            } else {
                // Sidebar is collapsed - don't remove component, just mark that it might need re-injection
                // The component will be re-injected when sidebar reopens
            }
        }
    });

    // Also check if map editor is already active
    if (get(mapEditorActivated) && localUserStore.isLogged()) {
        // Use retry mechanism here too
        let retries = 0;
        const maxRetries = 20;
        const retryInterval = 300;

        const tryInject = () => {
            if (!tryInjectBotTool()) {
                retries++;
                if (retries < maxRetries) {
                    setTimeout(tryInject, retryInterval);
                }
            }
        };

        // Try multiple times with different delays
        tryInject();
        setTimeout(tryInject, 500);
        setTimeout(tryInject, 1000);
    }
}

/**
 * Has the bot server put the Brick this person brought along beside them on this room's map (game #2005), once they are
 * signed in and the game has their place. The Brick stays where the person is brought along or walks in; nothing happens
 * for a guest, who brings nobody along.
 */
function ownPlace(): { x: number; y: number } | undefined {
    const player = gameManager.getCurrentGameScene()?.CurrentPlayer;
    return player ? { x: player.x, y: player.y } : undefined;
}

/** Points the camera at a Brick the game has been sent (the Brick page's "Show on map"); false when it is not among them. */
function showBrick(brickId: string): boolean {
    const scene = gameManager.getCurrentGameScene();
    if (!scene) return false;
    for (const player of scene.MapPlayersByKey.values()) {
        if (player.userUuid !== `bot-${brickId}`) continue;
        scene.getCameraManager().setPosition({ x: player.x, y: player.y }, 500);
        return true;
    }
    return false;
}

/** Points the camera at a spot of this room's map: where a Brick that lives here stands, when the game has not been sent it. */
function showSpot(spot: { x: number; y: number }): boolean {
    const scene = gameManager.getCurrentGameScene();
    if (!scene) return false;
    scene.getCameraManager().setPosition(spot, 500);
    return true;
}

function putVisitingBrickBeside(): void {
    // The Brick page brings a Brick along from where the person stands, and shows one that lives here
    provideOwnPosition(ownPlace);
    provideBrickLocator(showBrick, showSpot);
    // A Brick that dropped off the map while its person is still here is put back beside them
    botApiService.setOwnPlaceProvider(ownPlace);
    const sync = () => {
        // The player's sprite is made a moment after the room loads: the Brick appears where they stand, once the game knows
        // where that is. Never without it: the bot server would not put the Brick on the map
        stopWaitingForPlace?.();
        stopWaitingForPlace = waitForPlace(ownPlace, (place) => {
            stopWaitingForPlace = undefined;
            void botApiService.syncVisitingBrick(place, { entry: true });
        });
    };
    // One wait at a time: a room entered again replaces the wait of the one before
    stopWaitingToSignIn?.();
    stopWaitingToSignIn = undefined;
    stopWaitingForPlace?.();
    stopWaitingForPlace = undefined;
    if (get(userIsConnected)) {
        sync();
        return;
    }
    let done = false;
    const unsubscribe = userIsConnected.subscribe((connected) => {
        if (!connected || done) return;
        done = true;
        sync();
    });
    stopWaitingToSignIn = unsubscribe;
}

let stopWaitingToSignIn: (() => void) | undefined;
let stopWaitingForPlace: (() => void) | undefined;

// Function to notify bot-server when player enters room (for all users, authenticated or not)
function notifyRoomEnterForAllUsers(options: ExtensionModuleOptions) {
    // Initialize API service with minimal config (just for bot-server calls)
    // Even unauthenticated users need bots to spawn
    try {
        const botServerUrl = getBotServerUrl();
        console.log(`[Bot Extension] Derived bot-server URL: ${botServerUrl}`);
        botApiService.initialize(options.userAccessToken, options.adminUrl, options.roomId, botServerUrl);
        void import("../../BrickPublicPage/open")
            .then(({ installBrickPages }) => {
                if (_extensionOptions === options) installBrickPages(options.adminUrl);
            })
            .catch(() => undefined);

        // Notify bot-server that a player entered the room (spawns bots)
        // This should happen for ALL users, not just authenticated ones
        console.log(`[Bot Extension] Notifying room enter for: ${options.roomId}`);
        // The Brick the person brought along walks into this room with them (game #2005): signed-in people only
        putVisitingBrickBeside();
        const lifecycle = botEditorLifecycle;
        botApiService
            .notifyRoomEnter(options.roomId)
            .then(() => {
                console.log("[Bot Extension] Room enter notified");
                if (lifecycle !== botEditorLifecycle) return;
                // After bots spawn, try to register summon buttons
                // Give it a moment for bots to appear in the game scene
                if (summonRoomEnterTimeout !== null) {
                    clearTimeout(summonRoomEnterTimeout);
                }
                summonRoomEnterTimeout = setTimeout(() => {
                    summonRoomEnterTimeout = null;
                    registerSummonButtonsForBots();
                }, 3000);
            })
            .catch((e) => {
                console.error("[Bot Extension] Failed to notify room enter (bots may not spawn):", e);
            });
    } catch (e) {
        console.error("[Bot Extension] Failed to initialize API service for room enter:", e);
    }
}

// Store registered actions per RemotePlayer UUID so we can add them when menu opens
/** Exported for tests. */
export const registeredActionsByUuid = new Map<string, WokaMenuAction[]>();

// Subscribe to wokaMenuStore to add our actions when menu is initialized
let wokaMenuUnsubscriber: (() => void) | null = null;
let lastProcessedMenu: { userUuid: string; actionCount: number; shown: number } | null = null;
// The card whose template button was asked for (`shown`: the store's own count of that card's opening, so the same person's card
// replaced by another, a search card by the avatar's card, asks again), and the opening it was asked under
let templateAsked: { userUuid: string; shown: number; opening: number } | null = null;

// Counts the menus opened, so an answer that arrives after the card was closed (or reopened) adds nothing to it
let wokaMenuOpening = 0;
const SUMMON_ANSWER = "bot-summon";

// Whether Summon shows for you on a bot's card, kept only for a few seconds so a permission changed in Orbit shows the
// next time the card opens. Only a real yes or no is kept: when it could not be found out, the next look asks again.
const summonAnswers = new CardAnswers(
    (botId: string) => botApiService.getBotAccess(botId, "summon", localUserStore.getLocalUser()?.uuid),
    (answer) => (answer.allowed === null ? 0 : CARD_ANSWER_KEPT_MS)
);

/** Exported for tests. */
export function setupWokaMenuHook() {
    if (wokaMenuUnsubscriber) return; // Already set up

    wokaMenuUnsubscriber = wokaMenuStore.subscribe((menuData: WokaMenuData | undefined) => {
        // When the menu is cleared, an answer still on its way adds nothing
        if (!menuData) {
            lastProcessedMenu = null;
            templateAsked = null;
            wokaMenuOpening++;
            return;
        }

        // Only process if this is a fresh menu initialization
        // Fresh menu = actions array is empty (just initialized)
        // AND we haven't already processed this exact menu state
        const currentState = {
            userUuid: menuData.userUuid,
            actionCount: menuData.actions.length,
            shown: menuData.opening,
        };
        const isNewMenu =
            menuData.userUuid &&
            menuData.actions.length === 0 &&
            (!lastProcessedMenu ||
                lastProcessedMenu.userUuid !== currentState.userUuid ||
                lastProcessedMenu.shown !== currentState.shown ||
                lastProcessedMenu.actionCount !== 0);

        if (isNewMenu) {
            // A bot that shares a template offers "Use template" on its card whether or not Summon was registered for it yet (a bot
            // can appear between two registration polls): asked once for each card that opens, under the opening of that card
            if (templateAsked?.userUuid !== menuData.userUuid || templateAsked.shown !== menuData.opening) {
                const asked = { userUuid: menuData.userUuid, shown: menuData.opening, opening: ++wokaMenuOpening };
                templateAsked = asked;
                addTemplateAction(menuData.userUuid, () => asked.opening === wokaMenuOpening);
            }
            const actions = registeredActionsByUuid.get(menuData.userUuid);
            if (actions && actions.length > 0 && templateAsked) {
                // Mark as processed immediately
                lastProcessedMenu = currentState;
                const opening = templateAsked.opening;

                // Check if "Summon" action already exists (safety check)
                const hasSummon = menuData.actions.some((a) => a.actionName === "Summon");
                if (!hasSummon) {
                    // The card holds its buttons back until this is answered, so Summon never appears late
                    const isBotCard = menuData.userUuid.startsWith("bot-");
                    if (isBotCard) wokaMenuStore.expect(menuData.userUuid, SUMMON_ANSWER);
                    // Use microtask to add actions after current execution completes
                    // This prevents the subscription from firing again in the same tick
                    void Promise.resolve().then(async () => {
                        try {
                            // A person the owner has refused does not get a Summon button. When it cannot be found out
                            // (a guest, Orbit not answering) the button shows, and the real answer comes when it is used.
                            if (isBotCard) {
                                const access = await summonAnswers.get(menuData.userUuid.substring(4));
                                if (access.allowed === false) return;
                            }
                            if (opening !== wokaMenuOpening) return;
                            actions.forEach((action: WokaMenuAction) => {
                                // Double-check menu is still valid before adding
                                const currentMenu = get(wokaMenuStore);
                                if (currentMenu && currentMenu.userUuid === menuData.userUuid) {
                                    wokaMenuStore.addAction(action);
                                }
                            });
                        } finally {
                            if (isBotCard && opening === wokaMenuOpening) {
                                wokaMenuStore.settle(menuData.userUuid, SUMMON_ANSWER);
                            }
                        }
                    });
                }
            }
        }
    });
}

function clearSummonPollingTimers(): void {
    if (summonStartTimeout !== null) {
        clearTimeout(summonStartTimeout);
        summonStartTimeout = null;
    }
    if (summonRetryInterval !== null) {
        clearInterval(summonRetryInterval);
        summonRetryInterval = null;
    }
    if (summonRefreshInterval !== null) {
        clearInterval(summonRefreshInterval);
        summonRefreshInterval = null;
    }
}

function stopSummonButtonRegistration(): void {
    clearSummonPollingTimers();
    if (summonInitTimeout !== null) {
        clearTimeout(summonInitTimeout);
        summonInitTimeout = null;
    }
    if (summonRoomEnterTimeout !== null) {
        clearTimeout(summonRoomEnterTimeout);
        summonRoomEnterTimeout = null;
    }
    if (summonFallbackTimeout !== null) {
        clearTimeout(summonFallbackTimeout);
        summonFallbackTimeout = null;
    }
}

function scheduleSummonFallbackRetry(): void {
    if (summonFallbackTimeout !== null) {
        clearTimeout(summonFallbackTimeout);
    }
    summonFallbackTimeout = setTimeout(() => {
        summonFallbackTimeout = null;
        registerSummonButtonsForBots();
    }, 3000);
}

// Function to register summon button for bots
function registerSummonButtonsForBots() {
    try {
        const scene = gameManager.getCurrentGameScene();
        if (!scene) {
            // Retry after a delay if scene isn't ready (but don't spam logs)
            scheduleSummonFallbackRetry();
            return;
        }

        // Set up the woka menu hook if not already done
        setupWokaMenuHook();

        const remotePlayersRepo = scene.getRemotePlayersRepository();
        const players = remotePlayersRepo.getPlayers();
        const mapPlayersByKey = scene.MapPlayersByKey;

        // Get current player's UUID for summon callback
        const localUser = localUserStore.getLocalUser();

        if (!localUser) {
            // Retry if player not ready (but don't spam logs)
            scheduleSummonFallbackRetry();
            return;
        }

        const currentUuid = localUser.uuid;

        let registeredCount = 0;

        // Register summon button for each player
        players.forEach((playerData, userId) => {
            const remotePlayer = mapPlayersByKey.get(userId);
            if (!remotePlayer) {
                return;
            }

            const botUuid = playerData.userUuid;
            if (!botUuid) {
                return;
            }

            // Only register summon button for bots (bots have UUID starting with "bot-")
            if (!botUuid.startsWith("bot-")) {
                return;
            }

            // Check if we already registered for this player
            if (registeredActionsByUuid.has(botUuid)) {
                return;
            }

            // Create the action
            const summonAction = {
                actionName: "Summon",
                protected: false,
                priority: 0, // Between "Talk To" (1) and "Block" (-1)
                style: "bg-white/10 hover:bg-white/30",
                actionIcon: IconMapPin,
                callback: async () => {
                    try {
                        if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                            console.log(
                                `[Bot Extension] Summon button clicked for player ${playerData.name} (${botUuid})`
                            );
                        }

                        // Get current scene at click time (not when button was registered)
                        // This ensures we get the current scene instance, not a stale one after portaling
                        const currentScene = gameManager.getCurrentGameScene();
                        if (!currentScene) {
                            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                                console.warn(`[Bot Extension] Cannot summon - scene not available`);
                            }
                            showSummonFailure("failed", playerData.name);
                            return;
                        }

                        // Get current player position at click time
                        // Use CurrentPlayer sprite coordinates - these are always up-to-date
                        const currentPlayer = currentScene.CurrentPlayer;
                        if (!currentPlayer) {
                            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                                console.warn(`[Bot Extension] Cannot summon - current player not available`);
                            }
                            showSummonFailure("failed", playerData.name);
                            return;
                        }

                        // Use the sprite's current x/y coordinates directly - these are always up-to-date
                        const currentPosition = {
                            x: currentPlayer.x,
                            y: currentPlayer.y,
                        };

                        if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                            console.log(
                                `[Bot Extension] Current player position: (${currentPosition.x}, ${currentPosition.y})`
                            );
                        }

                        // Bot userUuid is in format "bot-{botId}", but BotManager stores by botId
                        // Strip the "bot-" prefix to get the actual botId
                        const botId = botUuid.startsWith("bot-") ? botUuid.substring(4) : botUuid;
                        // The owner may have limited who can summon the bot since the menu opened: say so, rather
                        // than do nothing
                        const access = await botApiService.getBotAccess(botId, "summon", currentUuid);
                        if (access.allowed === false) {
                            showSummonFailure("not_allowed", playerData.name, access.reason);
                            return;
                        }
                        // Their login did not come along: say so up front, as Summon itself would
                        if (access.allowed === null && access.signIn) {
                            showSummonFailure("sign_in", playerData.name);
                            return;
                        }
                        // Call summon API - it will validate if this is a bot
                        const result = await botApiService.summonBot(
                            botId, // Use botId (without "bot-" prefix)
                            currentUuid,
                            currentPosition.x,
                            currentPosition.y
                        );
                        if (!result.summoned) {
                            showSummonFailure(result.failure, playerData.name, result.reason);
                            return;
                        }
                        if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                            console.log(`[Bot Extension] Summon request sent successfully`);
                        }
                    } catch (error) {
                        // Anything unexpected still tells the player: nothing fails silently.
                        if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                            console.warn(`[Bot Extension] Summon failed for ${botUuid}:`, error);
                        }
                        showSummonFailure("failed", playerData.name);
                    }
                },
            };

            // Store the action by player UUID so we can add it when menu opens
            if (!registeredActionsByUuid.has(botUuid)) {
                registeredActionsByUuid.set(botUuid, [summonAction]);
                registeredCount++;
            }
        });

        // Only log if we actually did something
        if (registeredCount > 0) {
            console.log(
                `[Bot Extension] ✅ Stored ${registeredCount} summon button action(s) for registration when menu opens`
            );
        }
    } catch (error) {
        console.error("[Bot Extension] Error registering summon buttons:", error);
    }
}

/** Tell the player why a Summon did not happen, in a short line. Every failure goes through here. */
function showSummonFailure(failure: SummonFailure, botName: string | undefined, reason?: string): void {
    const name = botName || "The Brick";
    // The owner's limits come in the bot server's own words (the owner's line when one is set); without them, plain ones
    const text =
        reason ||
        (failure === "not_allowed"
            ? get(LL).mapEditor.edit.bots.page.access.summonRefused({ name })
            : get(LL).woka.summon[summonFailureLine(failure, localUserStore.isLogged())]({ name }));
    warningMessageStore.addWarningMessage(text, { closable: true });
}

// Function to initialize the bot editor integration
function initializeBotEditor(options: ExtensionModuleOptions) {
    console.log("[Bot Extension] Initializing bot editor, waiting for user connection...");

    clearSummonPollingTimers();

    // Start registering summon buttons immediately (don't wait for userIsConnected)
    // This ensures buttons are available as soon as bots spawn
    const startSummonButtonRegistration = () => {
        summonStartTimeout = null;
        // Try immediately
        registerSummonButtonsForBots();
        // Then retry every 3 seconds for the first 15 seconds (to catch bots as they spawn)
        let retries = 0;
        const maxRetries = 5;
        summonRetryInterval = setInterval(() => {
            retries++;
            registerSummonButtonsForBots();
            if (retries >= maxRetries) {
                if (summonRetryInterval !== null) {
                    clearInterval(summonRetryInterval);
                    summonRetryInterval = null;
                }
                // Then switch to less frequent polling (every 10 seconds)
                if (summonRefreshInterval !== null) {
                    clearInterval(summonRefreshInterval);
                }
                summonRefreshInterval = setInterval(registerSummonButtonsForBots, 10000);
            }
        }, 3000);
    };

    // Start registration after a short delay
    summonStartTimeout = setTimeout(startSummonButtonRegistration, 2000);

    // Wait for user to be connected, then set up bot editor UI (for authenticated users only)
    unsubscribeUserConnected = userIsConnected.subscribe((connected) => {
        console.log(`[Bot Extension] User connection status changed: ${connected}`);
        if (connected) {
            // Only set up bot editor UI for authenticated users
            if (localUserStore.isLogged()) {
                const lifecycle = botEditorLifecycle;
                setTimeout(() => {
                    // Stale if the extension was destroyed while we waited (room navigation).
                    if (lifecycle !== botEditorLifecycle) return;
                    setupBotEditor(options);
                }, 1000);
            }

            // Ensure summon buttons are registered (in case they weren't already)
            registerSummonButtonsForBots();

            if (unsubscribeUserConnected) {
                unsubscribeUserConnected();
                unsubscribeUserConnected = null;
            }
        }
    });

    // Also check if already connected
    const alreadyConnected = get(userIsConnected);
    console.log(`[Bot Extension] Already connected check: ${alreadyConnected}`);
    if (alreadyConnected) {
        if (localUserStore.isLogged()) {
            console.log("[Bot Extension] User already connected, setting up bot editor");
            const lifecycle = botEditorLifecycle;
            setTimeout(() => {
                // Stale if the extension was destroyed while we waited (room navigation).
                if (lifecycle !== botEditorLifecycle) return;
                setupBotEditor(options);
            }, 1000);
        }

        // Ensure summon buttons are registered
        registerSummonButtonsForBots();
    }
}

const botExtensionModule: ExtensionModule = {
    id: "workadventure-bots",
    calendarSynchronised: false,
    todoListSynchronized: false,

    init(roomMetadata: unknown, options: ExtensionModuleOptions) {
        console.log("Bot Extension Module initialized");

        stopSummonButtonRegistration();

        // Check if room changed (before storing new options or initializing service)
        // Compare with current roomId in BotApiService if it's already initialized
        const previousRoomId = _extensionOptions?.roomId || botApiService.getRoomId();
        const roomIdChanged = previousRoomId !== null && previousRoomId !== options.roomId;

        if (roomIdChanged) {
            console.log(`[Bot Extension] Room changed from ${previousRoomId} to ${options.roomId}`);
        }

        // Store options for later use
        _extensionOptions = options;

        // Notify room enter immediately (user is already in the room when module loads)
        // This ensures bots spawn even if userIsConnected hasn't fired yet
        console.log("[Bot Extension] Notifying room enter immediately on init");
        notifyRoomEnterForAllUsers(options);

        // If room changed and bot editor is open, trigger a reload
        if (roomIdChanged && botEditorOpen) {
            console.log("[Bot Extension] Room changed and bot editor is open, triggering reload");
            // Import dynamically to avoid circular dependency
            void import("./stores/BotEditorStore").then(({ roomChangeTriggerStore }) => {
                console.log("[Bot Extension] Updating roomChangeTriggerStore");
                roomChangeTriggerStore.update((n) => n + 1);
            });
        }

        // Also start summon button registration after bots have time to spawn
        summonInitTimeout = setTimeout(() => {
            summonInitTimeout = null;
            registerSummonButtonsForBots();
        }, 3000);

        // Initialize bot editor integration (for authenticated users)
        // This will call setupBotEditor if user is already connected
        initializeBotEditor(options);

        // Also ensure setupBotEditor is called if user is already connected and authenticated
        // This ensures the API service is updated with the new roomId
        if (localUserStore.isLogged()) {
            const alreadyConnected = get(userIsConnected);
            if (alreadyConnected) {
                console.log("[Bot Extension] User already connected, ensuring bot editor is set up for new room");
                const lifecycle = botEditorLifecycle;
                setTimeout(() => {
                    // Stale if the extension was destroyed while we waited (room navigation).
                    if (lifecycle !== botEditorLifecycle) return;
                    setupBotEditor(options);

                    // Wait a bit longer to ensure setupBotEditor has fully initialized subscriptions
                    setTimeout(() => {
                        // If BotEditor tool was selected before destroy() (user had it open when navigating),
                        // restore the tool selection and reopen the bot editor for the new room
                        if (wasBotEditorSelectedBeforeDestroy) {
                            console.log(
                                "[Bot Extension] BotEditor was selected before navigation, restoring and reopening for new room"
                            );
                            // Restore tool selection - this should trigger the subscription in setupBotEditor
                            // which will call openBotEditor() automatically
                            // eslint-disable-next-line @typescript-eslint/no-explicit-any
                            mapEditorSelectedToolStore.set(BOT_EDITOR_TOOL_NAME as any);
                            // Also call openBotEditor directly as a fallback (in case subscription hasn't fired yet)
                            setTimeout(() => {
                                // Check if tool selection was actually set (might have been overridden)
                                const currentTool = get(mapEditorSelectedToolStore);
                                if (currentTool === BOT_EDITOR_TOOL_NAME && !botEditorOpen) {
                                    console.log(
                                        "[Bot Extension] Tool selection restored but editor not open, opening now"
                                    );
                                    openBotEditor();
                                } else if (currentTool !== BOT_EDITOR_TOOL_NAME) {
                                    console.warn(
                                        `[Bot Extension] Tool selection was not restored (current: ${currentTool}), trying again...`
                                    );
                                    // Try again - something might have reset it
                                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                                    mapEditorSelectedToolStore.set(BOT_EDITOR_TOOL_NAME as any);
                                    setTimeout(() => {
                                        if (!botEditorOpen) {
                                            openBotEditor();
                                        }
                                    }, 200);
                                }
                            }, 300);
                        } else {
                            // Check if tool is currently selected (might have been preserved)
                            const selectedTool = get(mapEditorSelectedToolStore);
                            if (selectedTool === BOT_EDITOR_TOOL_NAME && !botEditorOpen) {
                                console.log(
                                    "[Bot Extension] BotEditor tool still selected, reopening bot editor for new room"
                                );
                                openBotEditor();
                            }
                        }
                    }, 800); // Increased delay to ensure setupBotEditor completes
                }, 500);
            }
        }
    },

    destroy() {
        // Check if BotEditor tool was selected before destroying
        // This allows us to restore it in init() if user was in bot editor when navigating
        wasBotEditorSelectedBeforeDestroy = get(mapEditorSelectedToolStore) === BOT_EDITOR_TOOL_NAME;

        // Store the roomId before destroying, so we can detect room changes when editor reopens
        // Don't clear lastRoomIdWhenEditorWasOpen - we need it to detect room changes
        // when the editor is reopened after navigating to a new map
        // Also, don't clear botEditorOpen state - we'll check if tool is still selected in init()

        // The waits of the room that is left (for the sign-in, for the player's sprite) end with it: they would post an entry sync for a
        // room the person is no longer in
        stopWaitingToSignIn?.();
        stopWaitingToSignIn = undefined;
        stopWaitingForPlace?.();
        stopWaitingForPlace = undefined;

        // Notify bot-server that player left the room (may despawn bots if room is empty)
        if (_extensionOptions?.roomId && botApiService.isInitialized()) {
            botApiService.notifyRoomLeave(_extensionOptions.roomId).catch((e) => {
                console.warn("[Bot Editor] Failed to notify room leave:", e);
            });
        }

        stopSummonButtonRegistration();

        if (unsubscribeUserConnected) {
            unsubscribeUserConnected();
            unsubscribeUserConnected = null;
        }
        if (unsubscribeMapEditor) {
            unsubscribeMapEditor();
            unsubscribeMapEditor = null;
        }
        if (unsubscribeMapEditorVisibility) {
            unsubscribeMapEditorVisibility();
            unsubscribeMapEditorVisibility = null;
        }
        unregisterEditTool?.();
        unregisterEditTool = undefined;
        unsubscribeSelectedToolBridge?.();
        unsubscribeSelectedToolBridge = undefined;
        if (unsubscribeSelectedTool) {
            unsubscribeSelectedTool();
            unsubscribeSelectedTool = null;
        }
        // Remove tool button (but don't unsubscribe from tool selection - we need to restore it)
        // Actually, we do need to unsubscribe to avoid memory leaks, but we'll restore selection in init()
        removeBotEditorTool();
        // Don't close bot editor here - just remove the component
        // The tool selection might still be "BotEditor", and we'll reopen it in init() if needed
        removeBotEditorComponent();
        botEditorOpen = false; // Mark as closed, but we'll check tool selection in init()
        // Don't switch to EntityEditor - preserve the tool selection so we can restore it in init()
        // Ensure Phaser tool is deactivated (in case closeBotEditor didn't handle it)
        try {
            destroyBotEditorTool();
        } catch (e) {
            console.warn("Error deactivating bot editor tool in destroy:", e);
        }
        sidebarContentElement = null;
        // The editor is no longer available after destroy — stale menu entries
        // must not remain clickable. _extensionOptions is intentionally NOT
        // cleared: init() needs the previous roomId for room-change detection.
        botEditorAvailableStore.set(false);
        // Invalidate any delayed setupBotEditor callbacks scheduled before this
        // destroy (e.g. waiting on userIsConnected) — they must not re-enable the
        // editor or reinitialize the API service for the previous room.
        botEditorLifecycle++;
        // Don't clear _extensionOptions - we need it to detect room changes
        // It will be updated in init() with the new roomId
    },
};

export default botExtensionModule;
