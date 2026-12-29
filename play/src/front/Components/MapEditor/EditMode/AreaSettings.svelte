<script lang="ts">
    // The settings of one area as plain rows: its name, what is turned on (with a switch), and what can be added
    // (with a plus). A row opens the setting's own page; the engine's property editors are reused there.
    import { onDestroy } from "svelte";
    import { get } from "svelte/store";
    import type { AreaDataProperties, AreaDataProperty, PlayAudioPropertyData } from "@workadventure/map-editor";
    import type { KlaxoonEvent } from "@workadventure/shared-utils";
    import { KlaxoonService } from "@workadventure/shared-utils";
    import type { ApplicationDefinitionInterface } from "@workadventure/messages";
    import { v4 as uuid } from "uuid";
    import { LL } from "../../../../i18n/i18n-svelte";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import type { AreaEditorTool } from "../../../Phaser/Game/MapEditor/Tools/AreaEditorTool";
    import { mapEditorSelectedAreaPreviewStore } from "../../../Stores/MapEditorStore";
    import {
        editAreaJustDrawnStore,
        editAreaNamingStore,
        editAreaSettingPageOpenStore,
        editAreaSettingsRequestStore,
        showUndoToast,
    } from "../../../Stores/EditModeStore";
    import type { AreaPreview } from "../../../Phaser/Components/MapEditor/AreaPreview";
    import { extensionModuleStore } from "../../../Stores/GameSceneStore";
    import type { ExtensionModule, ExtensionModuleAreaProperty } from "../../../ExternalModule/ExtensionModule";
    import { analyticsClient } from "../../../Administration/AnalyticsClient";
    import { connectionManager } from "../../../Connection/ConnectionManager";
    import PlayAudioPropertyEditor from "../PropertyEditor/PlayAudioPropertyEditor.svelte";
    import OpenWebsitePropertyEditor from "../PropertyEditor/OpenWebsitePropertyEditor.svelte";
    import OpenFilePropertyEditor from "../PropertyEditor/OpenFilePropertyEditor.svelte";
    import FocusablePropertyEditor from "../PropertyEditor/FocusablePropertyEditor.svelte";
    import SilentPropertyEditor from "../PropertyEditor/SilentPropertyEditor.svelte";
    import SpeakerMegaphonePropertyEditor from "../PropertyEditor/SpeakerMegaphonePropertyEditor.svelte";
    import ListenerMegaphonePropertyEditor from "../PropertyEditor/ListenerMegaphonePropertyEditor.svelte";
    import StartPropertyEditor from "../PropertyEditor/StartPropertyEditor.svelte";
    import ExitPropertyEditor from "../PropertyEditor/ExitPropertyEditor.svelte";
    import PersonalAreaPropertyEditor from "../PropertyEditor/PersonalAreaPropertyEditor.svelte";
    import RightsPropertyEditor from "../PropertyEditor/RightsPropertyEditor.svelte";
    import MatrixRoomPropertyEditor from "../PropertyEditor/MatrixRoomPropertyEditor.svelte";
    import TooltipPropertyButton from "../PropertyEditor/TooltipPropertyButton.svelte";
    import LivekitRoomPropertyEditor from "../PropertyEditor/LivekitRoomPropertyEditor.svelte";
    import HighlightPropertyEditor from "../PropertyEditor/HighlightPropertyEditor.svelte";
    import LockableAreaPropertyEditor from "../PropertyEditor/LockableAreaPropertyEditor.svelte";
    import MaxUsersInAreaPropertyEditor from "../PropertyEditor/MaxUsersInAreaPropertyEditor.svelte";
    import youtubeSvg from "../../images/applications/icon_youtube.svg";
    import klaxoonSvg from "../../images/applications/icon_klaxoon.svg";
    import googleDriveSvg from "../../images/applications/icon_google_drive.svg";
    import googleDocsSvg from "../../images/applications/icon_google_docs.svg";
    import googleSheetsSvg from "../../images/applications/icon_google_sheets.svg";
    import googleSlidesSvg from "../../images/applications/icon_google_slides.svg";
    import eraserSvg from "../../images/applications/icon_eraser.svg";
    import excalidrawSvg from "../../images/applications/icon_excalidraw.svg";
    import cardsSvg from "../../images/applications/icon_cards.svg";
    import tldrawJpeg from "../../images/applications/icon_tldraw.jpeg";
    import PanelHeader from "./PanelHeader.svelte";
    import type { AreaSettingRow } from "./areaProperties";
    import {
        WEB_APP_SUBTYPES,
        areaSettingRows,
        createAppProperty,
        createAreaProperty,
        describeAreaProperty,
        flagsOf,
        summarizeAreaProperty,
    } from "./areaProperties";
    import { IconChevronRight, IconLink, IconPencil, IconPlus, IconSearch, IconTrash } from "@wa-icons";

    let properties: AreaDataProperties = [];
    let areaName = "";
    let areaDescription = "";
    let areaSearchable = false;
    let renaming = false;
    let nameInput: HTMLInputElement;
    let openProperty: AreaDataProperty | undefined;
    let showApps = false;

    let lastPreview: AreaPreview | undefined;
    const unsubscribe = mapEditorSelectedAreaPreviewStore.subscribe((preview) => {
        // The store re-emits the same area after every change to it: only another area closes the open page.
        if (preview !== lastPreview) {
            openProperty = undefined;
            renaming = false;
            lastPreview = preview;
            // An area just drawn opens with the cursor in its name, so naming is the first thing to do.
            if (preview && get(editAreaJustDrawnStore) === preview.getAreaData().id) {
                renaming = true;
                requestAnimationFrame(() => nameInput?.focus());
            }
            editAreaJustDrawnStore.set(undefined);
        }
        if (!preview) return;
        properties = structuredClone(preview.getProperties());
        // The open page keeps showing the area's current copy of its setting: the server completes some of them
        // after they are added (a chat room gets its id), and the page is where that completion shows.
        if (openProperty) {
            const openId = openProperty.id;
            openProperty = properties.find((p) => p.id === openId);
        }
        areaName = preview.getAreaData().name;
        // Older areas have no description row; it is added when a description is first saved, so that picking the
        // area changes nothing (no undo entry, nothing sent).
        const description = preview.getProperties().find((p) => p.type === "areaDescriptionProperties");
        if (description?.type === "areaDescriptionProperties") {
            areaDescription = description.description ?? "";
            areaSearchable = description.searchable ?? false;
        } else {
            areaDescription = "";
            areaSearchable = false;
        }
    });
    onDestroy(unsubscribe);

    // "Settings" on the bar under the area: back from an open setting page to the area's own settings.
    let settingsRequests = $editAreaSettingsRequestStore;
    $: if ($editAreaSettingsRequestStore !== settingsRequests) {
        settingsRequests = $editAreaSettingsRequestStore;
        openProperty = undefined;
        renaming = false;
        showApps = false;
    }

    $: editAreaSettingPageOpenStore.set(openProperty !== undefined);
    onDestroy(() => editAreaSettingPageOpenStore.set(false));
    $: editAreaNamingStore.set(renaming && areaName.trim() === "");
    onDestroy(() => editAreaNamingStore.set(false));

    $: preview = $mapEditorSelectedAreaPreviewStore;
    $: flags = flagsOf(properties);
    $: allRows = areaSettingRows($LL, flags);
    $: turnedOn = properties.filter((p) => p.type !== "areaDescriptionProperties");

    let extensionRows = $extensionModuleStore.reduce(
        (acc: { [key: string]: ExtensionModuleAreaProperty }[], module: ExtensionModule) => {
            const areaProperty = module.areaMapEditor?.();
            if (areaProperty != undefined) acc.push(areaProperty);
            return acc;
        },
        []
    );

    // What can be added, in the list's order. A module's settings follow the built-in ones, except the portal: it
    // goes to a room like "Exit to a room", so it sits right under it.
    type AddItem =
        | { key: string; row: AreaSettingRow }
        | { key: string; subtype: string; areaProperty: ExtensionModuleAreaProperty };
    $: moduleItems = extensionRows.flatMap((extensionRow) =>
        Object.entries(extensionRow)
            .filter(([, areaProperty]) => areaProperty.shouldDisplayButton(properties))
            .map(([subtype, areaProperty]) => ({ key: `module-${subtype}`, subtype, areaProperty }))
    );
    $: addItems = ((): AddItem[] => {
        const items: AddItem[] = [];
        const placed = new Set<string>();
        for (const row of allRows) {
            if (row.available || row.blocked) items.push({ key: row.key + (row.subtype ?? ""), row });
            if (row.key === "exit") {
                for (const item of moduleItems.filter((m) => m.subtype === "teleport")) {
                    items.push(item);
                    placed.add(item.key);
                }
            }
        }
        for (const item of moduleItems) if (!placed.has(item.key)) items.push(item);
        return items;
    })();

    function refresh() {
        if (!preview) return;
        // A copy, as in the store subscription above: a setting page binds its fields to the open property, and
        // updateProperty must see the area's live data unchanged to snapshot the old state for undo.
        properties = structuredClone(preview.getProperties());
    }

    function tool(): AreaEditorTool | undefined {
        return gameManager.tryGetCurrentGameScene()?.getMapEditorModeManager()?.currentlyActiveTool as
            | AreaEditorTool
            | undefined;
    }

    function back() {
        if (openProperty) {
            openProperty = undefined;
            return;
        }
        tool()?.deselectArea?.();
    }

    // The app logos and the "integration is disabled" lines the old Add property list had.
    const APP_LOGOS: Record<(typeof WEB_APP_SUBTYPES)[number], string> = {
        youtube: youtubeSvg,
        klaxoon: klaxoonSvg,
        googleDrive: googleDriveSvg,
        googleDocs: googleDocsSvg,
        googleSheets: googleSheetsSvg,
        googleSlides: googleSlidesSvg,
        eraser: eraserSvg,
        excalidraw: excalidrawSvg,
        cards: cardsSvg,
        tldraw: tldrawJpeg,
    };
    function appActivated(subtype: (typeof WEB_APP_SUBTYPES)[number]): boolean {
        return connectionManager[`${subtype}ToolActivated`];
    }

    function add(type: AreaDataProperty["type"], subtype?: string, opensPage = true) {
        if (!preview) return;
        analyticsClient.addMapEditorProperty("area", type || "unknown");
        const property = createAreaProperty($LL, type, subtype);
        preview.addProperty(property);
        if (subtype === "klaxoon") openKlaxoonActivityPicker(property);
        if (type === "matrixRoomPropertyData" && flags.livekitRoomProperty) {
            const livekit = properties.find((p) => p.type === "livekitRoomProperty");
            if (livekit && livekit.type === "livekitRoomProperty") {
                const config = livekit.livekitRoomConfig ?? {
                    startWithAudioMuted: false,
                    startWithVideoMuted: false,
                    disableChat: false,
                };
                config.disableChat = true;
                livekit.livekitRoomConfig = config;
                update(livekit);
            }
        }
        refresh();
        showApps = false;
        if (opensPage) openProperty = properties.find((p) => p.id === property.id);
    }

    // "Make this an Audience": the Stage just added here gives way to an Audience of the Stage that already exists.
    function makeAudience(stagePropertyId: string, stageAreaId: string) {
        if (!preview) return;
        const audience = createAreaProperty($LL, "listenerMegaphone");
        if (audience.type !== "listenerMegaphone") return;
        audience.speakerZoneName = stageAreaId;
        analyticsClient.removeMapEditorProperty("area", "speakerMegaphone");
        analyticsClient.addMapEditorProperty("area", audience.type);
        preview.deleteProperty(stagePropertyId);
        preview.addProperty(audience);
        refresh();
        openProperty = properties.find((p) => p.id === audience.id);
    }

    function addApp(app: ApplicationDefinitionInterface) {
        if (!preview) return;
        analyticsClient.addMapEditorProperty("area", app.name);
        const property = createAppProperty(app);
        preview.addProperty(property);
        refresh();
        showApps = false;
        openProperty = properties.find((p) => p.id === property.id);
    }

    // Only the setting's own page removes a setting (the switches turn it off, they never delete it).
    function remove(id: string, removeAreaEntities?: boolean) {
        if (!preview) return;
        const removedProperty = properties.find((p) => p.id === id);
        analyticsClient.removeMapEditorProperty("area", removedProperty?.type || "unknown");
        const removed = preview.deleteProperty(id, removeAreaEntities);
        refresh();
        if (openProperty?.id === id) openProperty = undefined;
        // "… removed · Undo": the toast follows the removal, so a removal that did not happen (a personal desk with
        // objects in it asks first, and may be cancelled) shows none.
        if (removed && removedProperty) {
            const name = describeAreaProperty($LL, removedProperty, extensionRows).title;
            showUndoToast($LL.mapEditor.edit.areas.removedFromArea({ name }));
        }
    }

    // The switches: Off keeps the setting with all its choices, the game just acts as if it were not there.
    function setEnabled(property: AreaDataProperty, enabled: boolean) {
        if (!preview) return;
        // A copy, never the live property: updateProperty snapshots the old state for undo before it applies the
        // change. `disabled: false` is how an update says "drop the flag" (a merge cannot delete a key): the stored
        // setting then has no `disabled` at all, exactly as before the switch existed.
        update({ ...property, disabled: !enabled });
        refresh();
        if (openProperty?.id === property.id) {
            const openId = property.id;
            openProperty = properties.find((p) => p.id === openId);
        }
    }

    // The page has one title and one Remove; the property form's own header (a second title and ✕) is hidden.
    // Remove still goes through that form's own ✕, so anything it asked before removing (a personal area with
    // objects in it asks what to do with them) is still asked.
    let propertyForm: HTMLElement | undefined;
    function removeOpenProperty(id: string) {
        const formClose = propertyForm?.querySelector<HTMLButtonElement>(
            ":scope > .property-settings-container > .header button"
        );
        if (formClose) formClose.click();
        else remove(id);
    }

    function update(property: AreaDataProperty, removeAreaEntities?: boolean) {
        preview?.updateProperty(property, removeAreaEntities);
    }

    function openKlaxoonActivityPicker(app: AreaDataProperty) {
        if (!connectionManager.klaxoonToolClientId || app.type !== "openWebsite" || app.application !== "klaxoon") {
            return;
        }
        KlaxoonService.openKlaxoonActivityPicker(connectionManager.klaxoonToolClientId, (payload: KlaxoonEvent) => {
            app.link = KlaxoonService.getKlaxoonEmbedUrl(new URL(payload.url), connectionManager.klaxoonToolClientId);
            app.poster = payload.imageUrl ?? undefined;
            app.buttonLabel = payload.title ?? undefined;
            update(app);
        });
    }

    function onUpdateAudioProperty(event: CustomEvent<PlayAudioPropertyData>) {
        update(event.detail);
    }

    function saveName() {
        // Enter saves and takes the field away. Chrome fires blur when a focused field is removed (a second save,
        // and a second name label on the map), Firefox fires nothing (the game's keys stay off, as if a field were
        // still focused): so the field is blurred here first, once, and the save runs on that blur only.
        // The field saves on focusout, not blur: a press elsewhere (Done, a tool) fires blur and then focusout, and
        // taken away in between, the field's focusout never reaches the page, leaving the game's keys off (#2259).
        if (!renaming) return;
        renaming = false;
        if (nameInput && document.activeElement === nameInput) {
            nameInput.blur();
        }
        // Leaving the name as it was changes nothing: no update, nothing to undo.
        if (preview && areaName !== preview.getAreaData().name) preview.setAreaName(areaName);
    }
    function startRename() {
        renaming = true;
        requestAnimationFrame(() => nameInput?.focus());
    }
    function saveDescription() {
        if (!preview) return;
        const description = preview.getProperties().find((p) => p.type === "areaDescriptionProperties");
        if (description?.type === "areaDescriptionProperties") {
            // A copy, not the live property: updateProperty snapshots the old state for undo before it applies the change.
            preview.updateProperty({ ...description, description: areaDescription, searchable: areaSearchable });
        } else {
            preview.addProperty({
                id: uuid(),
                type: "areaDescriptionProperties",
                description: areaDescription,
                searchable: areaSearchable,
            });
        }
    }

    function deleteArea() {
        if (!preview) return;
        // The tool shows the "removed · Undo" toast itself, once the area really goes (a personal area with objects
        // asks first, and the page stays open until the answer: a cancelled removal keeps the area on screen).
        tool()?.handleDeleteAreaFrontCommandExecution(preview.getId(), undefined, () => tool()?.deselectArea?.());
    }
</script>

{#if preview}
    {#if openProperty}
        {@const property = openProperty}
        {@const described = describeAreaProperty($LL, property, extensionRows)}
        {@const off = property.disabled === true}
        <PanelHeader
            title={described.title}
            subtitle={areaName || $LL.mapEditor.edit.areas.unnamed()}
            onBack={back}
            backLabel={$LL.mapEditor.edit.areas.back()}
        />
        <div class="em-scroll properties-container em-prop-page" data-testid="area-property-page">
            <!-- On or Off, with the same switch as the list: Off keeps every choice made below. -->
            <div class="em-master">
                <span class="em-tile g"><svelte:component this={described.icon} font-size="18" /></span>
                <span class="em-tx">
                    <span class="em-master-t"
                        >{off ? $LL.mapEditor.edit.areas.off() : $LL.mapEditor.edit.areas.on()}</span
                    >
                    <span class="em-m"
                        >{off
                            ? $LL.mapEditor.edit.areas.offHint()
                            : summarizeAreaProperty($LL, property, described.text)}</span
                    >
                </span>
                <label class="em-switch-area">
                    <input
                        type="checkbox"
                        class="em-switch"
                        data-testid="area-property-switch"
                        checked={!off}
                        aria-label={described.title}
                        on:change={(e) => setEnabled(property, e.currentTarget.checked)}
                    />
                </label>
            </div>
            {#if off}
                <p class="em-off-note" data-testid="area-property-off-note">{$LL.mapEditor.edit.areas.offNote()}</p>
            {/if}
            <!-- Off: the form is dimmed, not locked; the choices can still be changed. -->
            <div class="em-prop-form" class:em-dim={off} bind:this={propertyForm}>
                {#if property.type === "focusable"}
                    <FocusablePropertyEditor
                        {property}
                        on:close={() => remove(property.id)}
                        on:change={() => update(property)}
                    />
                {:else if property.type === "highlight"}
                    <HighlightPropertyEditor
                        {property}
                        on:close={() => remove(property.id)}
                        on:change={() => update(property)}
                    />
                {:else if property.type === "silent"}
                    <SilentPropertyEditor on:close={() => remove(property.id)} on:change={() => update(property)} />
                {:else if property.type === "playAudio"}
                    <PlayAudioPropertyEditor
                        property={{ ...property, hideButtonLabel: true }}
                        isArea={true}
                        on:close={() => remove(property.id)}
                        on:audioLink={onUpdateAudioProperty}
                    />
                {:else if property.type === "openWebsite"}
                    <OpenWebsitePropertyEditor
                        {property}
                        isArea={true}
                        on:close={() => remove(property.id)}
                        on:change={() => update(property)}
                    />
                {:else if property.type === "speakerMegaphone"}
                    <SpeakerMegaphonePropertyEditor
                        {property}
                        on:close={() => remove(property.id)}
                        on:change={() => update(property)}
                        on:makeAudience={({ detail }) => makeAudience(property.id, detail)}
                    />
                {:else if property.type === "listenerMegaphone"}
                    <ListenerMegaphonePropertyEditor
                        {property}
                        on:close={() => remove(property.id)}
                        on:change={() => update(property)}
                    />
                {:else if property.type === "start"}
                    <StartPropertyEditor
                        {property}
                        startAreaName={areaName}
                        updateStartAreaNameCallback={(name) => {
                            setTimeout(() => {
                                if (name === areaName) return;
                                areaName = name;
                                saveName();
                            }, 100);
                        }}
                        on:close={() => remove(property.id)}
                        on:change={() => update(property)}
                    />
                {:else if property.type === "exit"}
                    <ExitPropertyEditor
                        {property}
                        on:close={() => remove(property.id)}
                        on:change={() => update(property)}
                    />
                {:else if property.type === "restrictedRightsPropertyData"}
                    <RightsPropertyEditor
                        restrictedRightsPropertyData={property}
                        on:close={() => remove(property.id)}
                        on:change={() => update(property)}
                    />
                {:else if property.type === "maxUsersInAreaPropertyData"}
                    <MaxUsersInAreaPropertyEditor
                        {property}
                        on:close={() => remove(property.id)}
                        on:change={() => update(property)}
                    />
                {:else if property.type === "lockableAreaPropertyData"}
                    <LockableAreaPropertyEditor
                        {property}
                        on:close={() => remove(property.id)}
                        on:change={() => update(property)}
                    />
                {:else if property.type === "personalAreaPropertyData"}
                    <PersonalAreaPropertyEditor
                        personalAreaPropertyData={property}
                        on:close={({ detail }) => remove(property.id, detail)}
                        on:change={({ detail }) => update(property, detail)}
                    />
                {:else if property.type === "extensionModule"}
                    {#each extensionRows as extensionRow, index (`extension-${index}`)}
                        {#if extensionRow[property.subtype] != undefined}
                            <svelte:component
                                this={extensionRow[property.subtype].AreaPropertyEditor}
                                extensionModuleAreaMapEditor={extensionRow}
                                {property}
                                on:close={() => remove(property.id)}
                                on:change={() => update(property)}
                            />
                        {/if}
                    {/each}
                {:else if property.type === "matrixRoomPropertyData"}
                    <MatrixRoomPropertyEditor
                        {property}
                        on:close={({ detail }) => remove(property.id, detail)}
                        on:change={() => update(property)}
                    />
                {:else if property.type === "tooltipPropertyData"}
                    <TooltipPropertyButton
                        {property}
                        on:close={() => remove(property.id)}
                        on:change={() => update(property)}
                    />
                {:else if property.type === "openFile"}
                    <OpenFilePropertyEditor
                        {property}
                        isArea={true}
                        on:close={() => remove(property.id)}
                        on:change={() => update(property)}
                    />
                {:else if property.type === "livekitRoomProperty"}
                    <LivekitRoomPropertyEditor
                        {property}
                        hasHighlightProperty={!!flags.highlight}
                        shouldDisableDisableChatButton={!!flags.matrixRoomPropertyData}
                        on:close={() => remove(property.id)}
                        on:change={() => update(property)}
                        on:highlightAreaOnEnter={() => add("highlight", undefined, false)}
                    />
                {/if}
            </div>
            <!-- Last, alone under a line, and saying what it does: it takes this setting out of the area, with its
                 choices (the switch above only turns it off); the area stays. -->
            <div class="em-danger-zone">
                <button
                    type="button"
                    class="em-remove"
                    data-testid="area-property-remove"
                    on:click={() => removeOpenProperty(property.id)}
                >
                    <IconTrash font-size="16" />{$LL.mapEditor.edit.areas.removeFromArea()}
                </button>
            </div>
        </div>
    {:else}
        <PanelHeader
            title={areaName || $LL.mapEditor.edit.areas.unnamed()}
            alignTop
            onBack={back}
            backLabel={$LL.mapEditor.edit.areas.back()}
        >
            <svelte:fragment slot="title">
                {#if renaming}
                    <input
                        bind:this={nameInput}
                        class="em-name-input"
                        type="text"
                        id="objectName"
                        bind:value={areaName}
                        placeholder={$LL.mapEditor.edit.areas.namePlaceholder()}
                        on:focusout={saveName}
                        on:keydown={(e) => e.key === "Enter" && saveName()}
                    />
                {:else}
                    <button type="button" class="em-name" data-testid="area-rename" on:click={startRename}>
                        <span>{areaName || $LL.mapEditor.edit.areas.unnamed()}</span>
                        <IconPencil font-size="14" />
                    </button>
                {/if}
            </svelte:fragment>
            <svelte:fragment slot="subtitle"
                >{renaming ? $LL.mapEditor.edit.areas.nameHint() : $LL.mapEditor.edit.areas.rename()}</svelte:fragment
            >
        </PanelHeader>
        <div class="em-scroll">
            <!-- The description belongs with the name: it is the first thing under it. Several lines, as in the old
                 editor, so line breaks are kept. -->
            <label class="em-desc">
                <span class="em-t">{$LL.mapEditor.edit.areas.description()}</span>
                <textarea
                    id="objectDescription"
                    rows="3"
                    bind:value={areaDescription}
                    placeholder={$LL.mapEditor.edit.areas.descriptionPlaceholder()}
                    on:change={saveDescription}
                />
                <span class="em-hint">{$LL.mapEditor.edit.areas.descriptionHint()}</span>
            </label>
            {#if turnedOn.length > 0}
                <div class="em-ebi">{$LL.mapEditor.edit.areas.inThisArea()}</div>
                {#each turnedOn as property (property.id)}
                    {@const described = describeAreaProperty($LL, property, extensionRows)}
                    {@const off = property.disabled === true}
                    <div class="em-row on" class:em-row-switched-off={off}>
                        <!-- The row opens the setting's page; the switch beside it turns the setting on or off. -->
                        <button type="button" class="em-row-main" on:click={() => (openProperty = property)}>
                            <span class="em-tile g em-dimmable"
                                ><svelte:component this={described.icon} font-size="18" /></span
                            >
                            <span class="em-tx em-dimmable">
                                <span class="em-th">
                                    <span class="em-t">{described.title}</span>
                                    {#if off}<span class="em-off-pill">{$LL.mapEditor.edit.areas.off()}</span>{/if}
                                </span>
                                <span class="em-m">{summarizeAreaProperty($LL, property, described.text)}</span>
                            </span>
                            <span class="em-chev"><IconChevronRight font-size="16" /></span>
                        </button>
                        <span class="em-row-divider" />
                        <label class="em-switch-area">
                            <input
                                type="checkbox"
                                class="em-switch"
                                checked={!off}
                                aria-label={described.title}
                                on:change={(e) => setEnabled(property, e.currentTarget.checked)}
                            />
                        </label>
                    </div>
                {/each}
            {/if}
            <div class="em-row">
                <span class="em-tile"><IconSearch font-size="18" /></span>
                <span class="em-tx">
                    <span class="em-t">{$LL.mapEditor.edit.areas.searchable()}</span>
                    <span class="em-m">{$LL.mapEditor.edit.areas.searchableText()}</span>
                </span>
                <input
                    type="checkbox"
                    class="em-switch"
                    id="searchable"
                    bind:checked={areaSearchable}
                    on:change={saveDescription}
                />
            </div>

            <div class="em-ebi">{$LL.mapEditor.edit.areas.addToArea()}</div>
            {#each addItems as item (item.key)}
                {#if "row" in item}
                    {@const row = item.row}
                    <button
                        type="button"
                        class="em-row"
                        class:em-row-off={row.blocked}
                        disabled={row.blocked}
                        data-testid={row.testId}
                        on:click={() => add(row.key, row.subtype, row.opensPage)}
                    >
                        <span class="em-tile"><svelte:component this={row.icon} font-size="18" /></span>
                        <span class="em-tx">
                            <span class="em-t">{row.title}</span>
                            <span class="em-m">{row.text}</span>
                        </span>
                        <span class="em-plus"><IconPlus font-size="14" /></span>
                    </button>
                {:else}
                    <button
                        type="button"
                        class="em-row"
                        data-testid={item.subtype}
                        on:click={() => add("extensionModule", item.subtype)}
                    >
                        <span class="em-tile"
                            ><svelte:component this={item.areaProperty.label?.icon ?? IconLink} font-size="18" /></span
                        >
                        <span class="em-tx">
                            <span class="em-t">{item.areaProperty.label?.title ?? item.subtype}</span>
                            <span class="em-m"
                                >{item.areaProperty.label?.text ??
                                    $LL.mapEditor.edit.properties.extensionModule.text()}</span
                            >
                        </span>
                        <span class="em-plus"><IconPlus font-size="14" /></span>
                    </button>
                {/if}
            {/each}
            <button type="button" class="em-row" data-testid="area-add-app" on:click={() => (showApps = !showApps)}>
                <span class="em-tile"><IconLink font-size="18" /></span>
                <span class="em-tx">
                    <span class="em-t">{$LL.mapEditor.edit.properties.app.title()}</span>
                    <span class="em-m">{$LL.mapEditor.edit.properties.app.text()}</span>
                </span>
                <span class="em-plus"><IconPlus font-size="14" /></span>
            </button>
            {#if showApps}
                <div class="em-apps">
                    {#each WEB_APP_SUBTYPES as subtype (subtype)}
                        <button
                            type="button"
                            class="em-chip"
                            disabled={!appActivated(subtype)}
                            data-testid="openWebsite{subtype.charAt(0).toUpperCase() + subtype.slice(1)}"
                            on:click={() => add("openWebsite", subtype)}
                        >
                            <img class="em-chip-logo" src={APP_LOGOS[subtype]} alt="" />
                            {$LL.mapEditor.properties[subtype].label()}
                        </button>
                    {/each}
                    {#each connectionManager.applications as app, index (`app-${index}`)}
                        <button type="button" class="em-chip" on:click={() => addApp(app)}>
                            {#if app.image}<img class="em-chip-logo" src={app.image} alt="" />{/if}
                            {app.name}
                        </button>
                    {/each}
                </div>
                {#each WEB_APP_SUBTYPES.filter((subtype) => !appActivated(subtype)) as subtype (subtype)}
                    <p class="em-apps-off">{$LL.mapEditor.properties[subtype].disabled()}</p>
                {/each}
            {/if}
            <div class="em-danger-zone">
                <button type="button" class="em-remove" data-testid="area-delete" on:click={deleteArea}>
                    <IconTrash font-size="16" />{$LL.mapEditor.edit.areas.deleteArea()}
                </button>
            </div>
        </div>
    {/if}
{/if}

<style>
    .em-scroll {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        overflow-x: hidden;
        scrollbar-width: thin;
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding-right: 2px;
    }
    .em-ebi {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 12px 0 4px;
        font-size: 10.5px;
        font-weight: 600;
        letter-spacing: 0.14em;
        text-transform: uppercase;
        color: #a78bfa;
    }
    .em-ebi:first-child {
        margin-top: 2px;
    }
    .em-ebi::before {
        content: "";
        width: 12px;
        height: 1px;
        background: currentColor;
    }
    .em-row {
        display: flex;
        align-items: center;
        gap: 11px;
        width: 100%;
        margin: 0;
        padding: 8px 0;
        border: 0;
        border-radius: 12px;
        background: transparent;
        font: inherit;
        color: #fff;
        text-align: left;
    }
    button.em-row {
        cursor: pointer;
    }
    .em-row.on {
        gap: 0;
        padding: 0;
    }
    .em-row-main {
        display: flex;
        align-items: center;
        gap: 11px;
        flex: 1;
        min-width: 0;
        min-height: 48px;
        margin: 0;
        /* No left padding: the icon lines up with the rows below (Listed in Places, Add to this area). */
        padding: 4px 6px 4px 0;
        border: 0;
        border-radius: 12px;
        background: transparent;
        font: inherit;
        color: #fff;
        text-align: left;
        cursor: pointer;
    }
    @media (hover: hover) {
        .em-row-main:hover {
            background: rgba(255, 255, 255, 0.08);
        }
    }
    .em-row-main:focus-visible {
        outline: 2px solid rgba(196, 181, 253, 0.9);
        outline-offset: -2px;
    }
    .em-chev {
        display: grid;
        place-items: center;
        flex: none;
        color: rgba(244, 242, 250, 0.64);
    }
    .em-row-divider {
        flex: none;
        width: 1px;
        height: 28px;
        margin: 0 2px;
        background: rgba(255, 255, 255, 0.14);
    }
    /* The tap area of a switch: 52 by 48, the switch itself stays 42 by 26 in the middle. */
    .em-switch-area {
        display: grid;
        place-items: center;
        flex: none;
        width: 52px;
        min-height: 48px;
        margin: 0;
        cursor: pointer;
    }
    /* A setting that is switched off stays in its place: its icon and words are faded, and it says "Off". */
    .em-row-switched-off .em-dimmable {
        opacity: 0.45;
    }
    .em-th {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
    }
    .em-off-pill {
        flex: none;
        padding: 1px 7px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.1);
        font-size: 10.5px;
        font-weight: 700;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.64);
    }
    .em-master {
        display: flex;
        align-items: center;
        gap: 11px;
        min-height: 56px;
        padding: 10px 6px 10px 14px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.05);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.18);
    }
    .em-master-t {
        font-size: 15px;
        font-weight: 700;
    }
    .em-off-note {
        margin: 0;
        padding: 8px 12px;
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.05);
        font-size: 12.5px;
        line-height: 1.35;
        color: rgba(244, 242, 250, 0.64);
    }
    .em-prop-form {
        display: flex;
        flex-direction: column;
    }
    .em-prop-form.em-dim {
        opacity: 0.45;
    }
    .em-row.on .em-t {
        font-weight: 700;
    }
    .em-tile {
        display: grid;
        place-items: center;
        flex: none;
        width: 24px;
        color: #fff;
    }
    .em-tx {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
    }
    .em-t {
        font-size: 14px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .em-m {
        font-size: 12.5px;
        line-height: 1.3;
        color: rgba(244, 242, 250, 0.64);
    }
    .em-plus {
        display: grid;
        place-items: center;
        flex: none;
        width: 28px;
        height: 28px;
        border-radius: 50%;
        background: rgba(255, 255, 255, 0.08);
    }
    @media (hover: hover) {
        button.em-row:not(:disabled):hover .em-plus {
            background: rgba(255, 255, 255, 0.16);
        }
    }
    .em-switch {
        appearance: none;
        flex: none;
        width: 42px;
        height: 26px;
        margin: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.14);
        position: relative;
        cursor: pointer;
        transition: background 150ms ease;
    }
    .em-switch::after {
        content: "";
        position: absolute;
        top: 3px;
        left: 3px;
        width: 20px;
        height: 20px;
        border-radius: 50%;
        background: #fff;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4);
        transition: left 150ms ease;
    }
    .em-switch:checked {
        background: linear-gradient(90deg, #8629fc, #4156f6);
    }
    .em-switch:checked::after {
        left: 19px;
    }
    .em-desc {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 4px 0 8px;
    }
    .em-hint {
        font-size: 12.5px;
        line-height: 1.35;
        color: rgba(244, 242, 250, 0.6);
    }
    .em-desc textarea {
        width: 100%;
        min-height: 64px;
        padding: 9px 12px;
        border: 0;
        border-radius: 12px;
        background: rgba(0, 0, 0, 0.25);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.18);
        font: inherit;
        font-size: 14px;
        line-height: 1.4;
        color: #fff;
        outline: none;
        resize: vertical;
    }
    .em-desc textarea:focus-visible {
        box-shadow: inset 0 0 0 2px rgba(196, 181, 253, 0.9);
    }
    .em-name {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        max-width: 100%;
        margin: 0;
        padding: 0;
        border: 0;
        background: transparent;
        font: inherit;
        color: #fff;
        cursor: pointer;
    }
    .em-name span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .em-name :global(svg) {
        flex: none;
        color: rgba(244, 242, 250, 0.64);
    }
    .em-name-input {
        width: 100%;
        height: 34px;
        padding: 0 10px;
        border: 0;
        border-radius: 10px;
        background: rgba(0, 0, 0, 0.25);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.4);
        font: inherit;
        font-size: 16px;
        font-weight: 600;
        color: #fff;
        outline: none;
    }
    .em-apps {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        padding: 4px 0 8px 35px;
    }
    .em-chip {
        height: 30px;
        padding: 0 12px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.18);
        font: inherit;
        font-size: 13px;
        color: #fff;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 6px;
    }
    .em-chip:disabled {
        opacity: 0.45;
        cursor: not-allowed;
    }
    .em-chip-logo {
        width: 16px;
        height: 16px;
        border-radius: 3px;
        object-fit: contain;
    }
    .em-apps-off {
        margin: 0;
        padding: 0 0 4px 35px;
        font-size: 12px;
        color: rgba(244, 242, 250, 0.6);
    }
    .em-remove {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        align-self: flex-start;
        min-height: 44px;
        margin: 14px 0 4px;
        min-height: 44px;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        background: rgba(233, 109, 81, 0.14);
        font: inherit;
        font-size: 13px;
        font-weight: 600;
        color: #f7a48f;
        cursor: pointer;
    }
    .em-prop-page {
        gap: 8px;
    }
    /* What deletes or turns off: last on the page, under a line, away from everything else. */
    .em-danger-zone {
        display: flex;
        margin-top: 14px;
        padding-top: 14px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
    }
    .em-danger-zone .em-remove {
        margin: 0 0 4px;
    }
    /* A setting that cannot go with one already on (Stage next to a meeting room): shown, greyed, not tappable. */
    button.em-row.em-row-off {
        opacity: 0.45;
        cursor: not-allowed;
    }
    .em-prop-form > :global(.property-settings-container > .header) {
        display: none;
    }
    .em-prop-page :global(.property-settings-container) {
        /* Today's property forms, on the panel's ink. */
        color: #fff;
    }
</style>
