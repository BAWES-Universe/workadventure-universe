<script lang="ts">
    // The Doors panel: the doors to pick from, or, for the door picked on the map, where it goes and how it looks.
    import { onMount } from "svelte";
    import { readable } from "svelte/store";
    import type { DoorLook } from "@workadventure/map-editor";
    import { DoorBackAction, type DoorBackAnswer } from "@workadventure/messages";
    import { ENTITY_UPLOAD_SUPPORTED_FORMATS_FRONT } from "@workadventure/map-editor";
    import { LL } from "../../../../i18n/i18n-svelte";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import type { DoorEditorTool } from "../../../Phaser/Game/MapEditor/Tools/DoorEditorTool";
    import type { EntityVariant } from "../../../Phaser/Game/MapEditor/Entities/EntityVariant";
    import {
        DOOR_COLORS,
        DOOR_STYLES,
        doorImageUrl,
        doorOf,
        doorStyle,
        type DoorKind,
    } from "../../../Phaser/Game/Doors/doorStyles";
    import { doorLinkName, parseDoorLink, sameRoom } from "../../../Phaser/Game/Doors/doorDestination";
    import { doorInHandStore, doorRevisionStore, doorSelectedStore } from "../../../Stores/DoorStore";
    import { gameSceneStore } from "../../../Stores/GameSceneStore";
    import { mobileLayoutStore } from "../../../Stores/MobileLayoutStore";
    import { mapEditorVisibilityStore } from "../../../Stores/MapEditorStore";
    import { START_ROOM_URL } from "../../../Enum/EnvironmentVariable";
    import PanelHeader from "./PanelHeader.svelte";
    import { IconCheck, IconCloudUpload, IconHome, IconLink, IconSearch, IconTrash } from "@wa-icons";

    /** Uploads tagged like this are offered with the doors. */
    const DOORS_TAG = "Doors";
    const MAX_UPLOAD = 2 * 1024 * 1024;
    const SIZES = ["s", "m", "l"] as const;

    interface Destination {
        url: string;
        name: string;
        line: string;
        thumbnail?: string;
    }

    function tool(): DoorEditorTool | undefined {
        return gameManager.tryGetCurrentGameScene()?.getMapEditorModeManager()?.currentlyActiveTool as
            | DoorEditorTool
            | undefined;
    }

    $: scene = $gameSceneStore ?? gameManager.tryGetCurrentGameScene();
    $: variantsStore =
        scene?.getEntitiesCollectionsManager().getEntitiesPrefabsVariantStore() ?? readable<EntityVariant[]>([]);
    $: own = $variantsStore
        .map((variant) => variant.defaultPrefab)
        .filter((prefab) => prefab.type === "Custom" && prefab.tags.includes(DOORS_TAG));

    // The picked door, read again whenever a door on the map changes (an edit, an undo, someone else).
    $: selected = readDoor($doorSelectedStore, $doorRevisionStore);
    function readDoor(areaId: string | undefined, _revision: number) {
        if (!areaId) return undefined;
        const area = gameManager.tryGetCurrentGameScene()?.getGameMap().getGameMapAreas()?.getArea(areaId);
        const exit = area && doorOf(area);
        return exit ? { id: areaId, exit, door: exit.door } : undefined;
    }

    function styleName(door: DoorLook): string {
        const style = doorStyle(door.style);
        return style ? $LL.mapEditor.edit.doors.styles[style.id]() : $LL.mapEditor.edit.doors.styles.own();
    }

    // The picker.
    let searchTerm = "";
    let kind: DoorKind | "all" = "all";
    let uploading = false;
    let uploadFailed = false;
    let fileInput: HTMLInputElement;

    $: kinds = [
        { id: "all" as const, label: $LL.mapEditor.edit.doors.all() },
        { id: "door" as const, label: $LL.mapEditor.edit.doors.doors() },
        { id: "gate" as const, label: $LL.mapEditor.edit.doors.gates() },
        { id: "portal" as const, label: $LL.mapEditor.edit.doors.portals() },
    ];
    $: term = searchTerm.trim().toLowerCase();
    $: choices = [
        ...DOOR_STYLES.filter((style) => kind === "all" || style.kind === kind).map((style) => ({
            key: style.id as string,
            name: $LL.mapEditor.edit.doors.styles[style.id](),
            look: { style: style.id, size: "m" } as DoorLook,
        })),
        ...own
            .filter(() => kind === "all" || kind === "door")
            .map((prefab) => ({
                key: prefab.id,
                name: prefab.name,
                look: { style: "own", image: prefab.imagePath, size: "m" as const },
            })),
    ].filter((choice) => choice.name.toLowerCase().includes(term));

    function pick(look: DoorLook) {
        doorInHandStore.set(look);
        // On a phone the panel covers the map: it steps aside for the tap.
        if ($mobileLayoutStore) mapEditorVisibilityStore.set(false);
    }

    async function upload(files: FileList | null) {
        const file = files?.item(0);
        const doorTool = tool();
        if (!file || !doorTool) return;
        uploadFailed = false;
        if (!ENTITY_UPLOAD_SUPPORTED_FORMATS_FRONT.includes(file.type) || file.size > MAX_UPLOAD) {
            uploadFailed = true;
            return;
        }
        uploading = true;
        try {
            const image = await doorTool.addDoorPicture(file, DOORS_TAG);
            pick({ style: "own", image, size: "m" });
        } catch (e) {
            console.error(e);
            uploadFailed = true;
        } finally {
            uploading = false;
        }
    }

    // Where it goes.
    let roomSearch = "";
    let rooms: Destination[] = [];
    let roomsState: "idle" | "loading" | "ready" | "failed" = "idle";

    async function loadRooms() {
        roomsState = "loading";
        try {
            const connection = gameManager.getCurrentGameScene().connection;
            if (!connection) throw new Error("No connection");
            const universe = await connection.queryRoomsFromSameUniverse();
            rooms = universe.worlds.flatMap((world) =>
                world.rooms
                    .filter((room) => !room.isCurrent)
                    .map((room) => ({
                        url: room.roomUrl,
                        name: room.name,
                        line: world.name,
                        thumbnail: world.thumbnailUrl,
                    }))
            );
            roomsState = "ready";
        } catch (e) {
            console.warn("Could not list the rooms for the door", e);
            roomsState = "failed";
        }
    }

    // The rooms are asked for once, when a door's settings first open; each door starts with an empty search.
    onMount(() =>
        doorSelectedStore.subscribe((areaId) => {
            roomSearch = "";
            if (areaId && roomsState === "idle") void loadRooms();
        })
    );

    $: headquarters = START_ROOM_URL?.startsWith("/@/")
        ? {
              url: START_ROOM_URL,
              name: $LL.mapEditor.edit.doors.headquarters(),
              line: $LL.mapEditor.edit.doors.headquartersHint(),
          }
        : undefined;
    $: roomTerm = roomSearch.trim().toLowerCase();
    $: typedLink = parseDoorLink(roomSearch);
    $: shownRooms = rooms.filter(
        (room) => room.name.toLowerCase().includes(roomTerm) || room.line.toLowerCase().includes(roomTerm)
    );
    $: showHeadquarters = headquarters !== undefined && headquarters.name.toLowerCase().includes(roomTerm);

    // The door's address is passed in, so the rows are drawn again when it changes.
    $: current = selected?.exit.url;
    function goesTo(url: string, door: string | undefined): boolean {
        return !!door && sameRoom(door, url, window.location.href);
    }

    // A link that is none of the rows below, shown as its own picked row.
    $: otherLink =
        current && ![...rooms, ...(headquarters ? [headquarters] : [])].some((r) => goesTo(r.url, current))
            ? current
            : undefined;

    function goTo(url: string, name: string) {
        if (!selected) return;
        tool()?.changeDoor(selected.id, { url, areaName: "", door: { label: name } });
        roomSearch = "";
    }

    // Door back: the door in the other room that leads here, offered only where this person may edit that room.
    let back: DoorBackAnswer | undefined;
    let backFor = "";
    let backBusy = false;
    let backFailed = false;

    async function askDoorBack(action: DoorBackAction) {
        const door = selected?.door;
        const url = selected?.exit.url;
        const connection = gameManager.tryGetCurrentGameScene()?.connection;
        if (!door || !url || !connection) return;
        const asked = url;
        backBusy = true;
        backFailed = false;
        try {
            const answer = await connection.queryDoorBack({
                roomUrl: new URL(url, window.location.href).toString(),
                action,
                style: door.style,
                color: door.color,
                size: door.size,
                image: door.image,
                // The door over there leads here, so it carries this room's name.
                label:
                    gameManager.getCurrentGameScene().room.roomName ??
                    doorLinkName(window.location.pathname, window.location.href),
            });
            if (backFor !== asked) return;
            back = answer;
            // Asked to add one and none is there: the room had no free spot for it.
            backFailed = action === DoorBackAction.DOOR_BACK_ADD && answer.allowed && !answer.present;
        } catch (e) {
            console.warn("Door back did not work", e);
            if (backFor === asked && action !== DoorBackAction.DOOR_BACK_CHECK) backFailed = true;
        } finally {
            if (backFor === asked) backBusy = false;
        }
    }

    /** Asked again whenever the picked door leads somewhere else. */
    function checkDoorBack(url: string | undefined) {
        if ((url ?? "") === backFor) return;
        backFor = url ?? "";
        back = undefined;
        backBusy = false;
        backFailed = false;
        if (url) void askDoorBack(DoorBackAction.DOOR_BACK_CHECK);
    }
    $: checkDoorBack(current);

    $: backOn = back?.present ?? false;
    // A door placed by hand in the other room is not this switch's to take away.
    $: backLocked = backBusy || (backOn && !back?.removable);

    function change(door: Partial<DoorLook>) {
        if (selected) tool()?.changeDoor(selected.id, { door });
    }
</script>

{#if selected}
    <PanelHeader
        title={styleName(selected.door)}
        subtitle={$LL.mapEditor.edit.doors.walkIn()}
        onBack={() => doorSelectedStore.set(undefined)}
    />
    <div class="em-scroll" data-testid="door-settings">
        <div class="em-sech">{$LL.mapEditor.edit.doors.goesTo()}</div>
        <label class="em-search">
            <IconSearch font-size="16" />
            <input
                type="text"
                placeholder={$LL.mapEditor.edit.doors.searchRooms()}
                bind:value={roomSearch}
                data-testid="door-destination-search"
            />
        </label>
        <div class="em-list">
            {#if typedLink}
                <button
                    type="button"
                    class="em-row"
                    data-testid="door-use-link"
                    on:click={() => typedLink && goTo(typedLink, doorLinkName(typedLink, window.location.href))}
                >
                    <span class="em-row-pic"><IconLink font-size="18" /></span>
                    <span class="em-row-text">
                        <b>{$LL.mapEditor.edit.doors.useLink()}</b>
                        <small>{typedLink}</small>
                    </span>
                </button>
            {:else if otherLink && !roomTerm}
                <div class="em-row on">
                    <span class="em-row-pic"><IconLink font-size="18" /></span>
                    <span class="em-row-text">
                        <b>{selected.door.label ?? $LL.mapEditor.edit.doors.link()}</b>
                        <small>{otherLink}</small>
                    </span>
                    <IconCheck font-size="18" />
                </div>
            {/if}
            {#each shownRooms as room (room.url)}
                <button
                    type="button"
                    class="em-row"
                    class:on={goesTo(room.url, current)}
                    aria-pressed={goesTo(room.url, current)}
                    on:click={() => goTo(room.url, room.name)}
                >
                    <span class="em-row-pic" style={room.thumbnail ? `background-image: url("${room.thumbnail}")` : ""}>
                        {#if !room.thumbnail}{room.name.charAt(0).toUpperCase()}{/if}
                    </span>
                    <span class="em-row-text">
                        <b>{room.name}</b>
                        <small>{room.line}</small>
                    </span>
                    {#if goesTo(room.url, current)}<IconCheck font-size="18" />{/if}
                </button>
            {/each}
            {#if headquarters && showHeadquarters}
                <button
                    type="button"
                    class="em-row"
                    class:on={goesTo(headquarters.url, current)}
                    aria-pressed={goesTo(headquarters.url, current)}
                    on:click={() => headquarters && goTo(headquarters.url, headquarters.name)}
                >
                    <span class="em-row-pic"><IconHome font-size="18" /></span>
                    <span class="em-row-text">
                        <b>{headquarters.name}</b>
                        <small>{headquarters.line}</small>
                    </span>
                    {#if goesTo(headquarters.url, current)}<IconCheck font-size="18" />{/if}
                </button>
            {/if}
            {#if roomsState === "loading"}
                <p class="em-empty">{$LL.mapEditor.edit.doors.loadingRooms()}</p>
            {:else if roomsState === "failed"}
                <p class="em-empty">{$LL.mapEditor.edit.doors.roomsError()}</p>
            {:else if roomTerm && !typedLink && shownRooms.length === 0 && !showHeadquarters}
                <p class="em-empty">{$LL.mapEditor.edit.doors.noRooms()}</p>
            {/if}
        </div>

        {#if back?.allowed}
            <div class="em-back-row">
                <span class="em-row-text">
                    <b>{$LL.mapEditor.edit.doors.doorBack()}</b>
                    <small class="em-wrap">
                        {#if backFailed}
                            {$LL.mapEditor.edit.doors.doorBackFailed({ room: selected.door.label ?? "" })}
                        {:else if backOn}
                            {$LL.mapEditor.edit.doors.doorBackDone({ room: selected.door.label ?? "" })}
                        {:else}
                            {$LL.mapEditor.edit.doors.doorBackHint({ room: selected.door.label ?? "" })}
                        {/if}
                    </small>
                </span>
                <button
                    type="button"
                    role="switch"
                    class="em-switch"
                    class:on={backOn}
                    aria-checked={backOn}
                    aria-label={$LL.mapEditor.edit.doors.doorBack()}
                    data-testid="door-back"
                    disabled={backLocked}
                    on:click={() =>
                        void askDoorBack(backOn ? DoorBackAction.DOOR_BACK_REMOVE : DoorBackAction.DOOR_BACK_ADD)}
                />
            </div>
        {/if}

        <div class="em-sech">{$LL.mapEditor.edit.doors.look()}</div>
        <div class="em-look">
            <div class="em-colors" role="group" aria-label={$LL.mapEditor.edit.doors.color()}>
                <button
                    type="button"
                    class="em-color em-nocolor"
                    class:on={!selected.door.color}
                    aria-pressed={!selected.door.color}
                    aria-label={$LL.mapEditor.edit.doors.noColor()}
                    title={$LL.mapEditor.edit.doors.noColor()}
                    on:click={() => change({ color: undefined })}
                />
                {#each DOOR_COLORS as color (color)}
                    <button
                        type="button"
                        class="em-color"
                        class:on={selected.door.color === color}
                        aria-pressed={selected.door.color === color}
                        aria-label={color}
                        style="--door-color: {color}"
                        on:click={() => change({ color })}
                    />
                {/each}
            </div>
            <div class="em-sizes" role="group" aria-label={$LL.mapEditor.edit.doors.size()}>
                {#each SIZES as size (size)}
                    <button
                        type="button"
                        class:on={(selected.door.size ?? "m") === size}
                        aria-pressed={(selected.door.size ?? "m") === size}
                        on:click={() => change({ size })}>{size.toUpperCase()}</button
                    >
                {/each}
            </div>
        </div>
    </div>
    <button
        type="button"
        class="em-delete"
        data-testid="door-delete"
        on:click={() => selected && tool()?.deleteDoor(selected.id)}
    >
        <IconTrash font-size="16" />
        {$LL.mapEditor.edit.doors.delete()}
    </button>
{:else}
    <PanelHeader
        title={$LL.mapEditor.edit.doors.title()}
        subtitle={$mobileLayoutStore
            ? $LL.mapEditor.edit.doors.subtitlePhone()
            : $LL.mapEditor.edit.doors.subtitleDesktop()}
    />
    <label class="em-search">
        <IconSearch font-size="16" />
        <input type="search" placeholder={$LL.mapEditor.edit.doors.search()} bind:value={searchTerm} />
    </label>
    <div class="em-chips">
        {#each kinds as entry (entry.id)}
            <button type="button" class:on={kind === entry.id} on:click={() => (kind = entry.id)}>{entry.label}</button>
        {/each}
    </div>
    <div class="em-scroll">
        <div class="em-grid" data-testid="door-grid">
            {#each choices as choice (choice.key)}
                <button
                    type="button"
                    class="em-door"
                    class:on={$doorInHandStore?.style === choice.look.style &&
                        $doorInHandStore?.image === choice.look.image}
                    data-testid="door-choice-{choice.key}"
                    on:click={() => pick(choice.look)}
                >
                    <img src={doorImageUrl(choice.look)} alt="" loading="lazy" />
                    <span>{choice.name}</span>
                </button>
            {/each}
        </div>
        {#if choices.length === 0}
            <p class="em-empty">{$LL.mapEditor.edit.doors.none()}</p>
        {/if}
    </div>
    {#if uploadFailed}
        <p class="em-empty" role="alert">{$LL.mapEditor.edit.doors.uploadError()}</p>
    {/if}
    <input
        bind:this={fileInput}
        type="file"
        class="hidden"
        accept={ENTITY_UPLOAD_SUPPORTED_FORMATS_FRONT}
        data-testid="door-upload-input"
        on:change={() => {
            void upload(fileInput.files).finally(() => (fileInput.value = ""));
        }}
    />
    <button type="button" class="em-upload-btn" disabled={uploading} on:click={() => fileInput.click()}>
        <IconCloudUpload font-size="18" />
        {uploading ? $LL.mapEditor.edit.doors.uploading() : $LL.mapEditor.edit.doors.addYourOwn()}
    </button>
{/if}

<style>
    button {
        font: inherit;
        cursor: pointer;
        margin: 0;
    }
    .em-search {
        display: flex;
        align-items: center;
        gap: 8px;
        flex: none;
        height: 40px;
        margin: 0;
        padding: 0 14px;
        border-radius: 999px;
        background: rgba(0, 0, 0, 0.25);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.18);
        color: rgba(244, 242, 250, 0.5);
    }
    .em-search input {
        flex: 1;
        min-width: 0;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 14px;
        color: #fff;
        outline: none;
    }
    .em-search input:focus {
        box-shadow: none;
    }
    .em-search:focus-within {
        box-shadow: inset 0 0 0 1px rgba(196, 181, 253, 0.7);
    }
    .em-search input::placeholder {
        color: rgba(244, 242, 250, 0.45);
    }
    .em-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        flex: none;
    }
    .em-chips button {
        padding: 6px 14px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        font-size: 13px;
        font-weight: 600;
        color: #fff;
    }
    .em-chips button.on {
        background: #7c3aed;
    }
    .em-scroll {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        overflow-x: hidden;
        scrollbar-width: thin;
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding-right: 2px;
    }
    .em-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(82px, 1fr));
        gap: 8px;
    }
    .em-door {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        padding: 8px 4px;
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.04);
        color: rgba(244, 242, 250, 0.8);
        font-size: 11.5px;
        line-height: 1.2;
        text-align: center;
    }
    .em-door img {
        width: 56px;
        height: 72px;
        object-fit: contain;
    }
    .em-door.on {
        border-color: #a78bfa;
        background: rgba(124, 58, 237, 0.22);
        color: #fff;
    }
    .em-sech {
        flex: none;
        margin-top: 6px;
        font-size: 12px;
        font-weight: 600;
        letter-spacing: 0.1em;
        text-transform: uppercase;
        color: #a78bfa;
    }
    .em-list {
        display: flex;
        flex-direction: column;
        gap: 4px;
        flex: none;
        max-height: 260px;
        overflow-y: auto;
        scrollbar-width: thin;
    }
    .em-row {
        display: flex;
        align-items: center;
        gap: 10px;
        flex: none;
        width: 100%;
        padding: 6px 8px;
        border: 1px solid transparent;
        border-radius: 12px;
        background: transparent;
        color: #fff;
        text-align: left;
    }
    @media (hover: hover) {
        button.em-row:hover {
            background: rgba(255, 255, 255, 0.06);
        }
    }
    .em-row.on {
        border-color: rgba(167, 139, 250, 0.6);
        background: rgba(124, 58, 237, 0.22);
    }
    .em-row-pic {
        display: grid;
        place-items: center;
        flex: none;
        width: 44px;
        height: 32px;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.08) center / cover;
        font-size: 13px;
        font-weight: 700;
    }
    .em-row-text {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
    }
    .em-row-text b,
    .em-row-text small {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .em-row-text b {
        font-size: 13.5px;
        font-weight: 600;
    }
    .em-row-text small {
        font-size: 12px;
        color: rgba(244, 242, 250, 0.6);
    }
    .em-back-row {
        display: flex;
        align-items: center;
        gap: 10px;
        flex: none;
        padding: 4px 2px;
    }
    .em-row-text small.em-wrap {
        white-space: normal;
    }
    .em-switch {
        position: relative;
        flex: none;
        width: 40px;
        height: 24px;
        padding: 0;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.16);
    }
    .em-switch::after {
        content: "";
        position: absolute;
        top: 3px;
        left: 3px;
        width: 18px;
        height: 18px;
        border-radius: 50%;
        background: #fff;
        transition: transform 150ms ease;
    }
    .em-switch.on {
        background: #7c3aed;
    }
    .em-switch.on::after {
        transform: translateX(16px);
    }
    .em-switch:disabled {
        opacity: 0.6;
        cursor: default;
    }
    .em-look {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 10px;
        flex: none;
        padding: 2px;
    }
    .em-colors {
        display: flex;
        gap: 8px;
    }
    .em-color {
        width: 24px;
        height: 24px;
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: var(--door-color);
    }
    .em-nocolor {
        background: linear-gradient(135deg, transparent 45%, #f7a48f 45%, #f7a48f 55%, transparent 55%);
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.35);
    }
    .em-color.on {
        outline: 2px solid #fff;
        outline-offset: 2px;
    }
    .em-sizes {
        display: flex;
        gap: 2px;
        padding: 2px;
        border-radius: 999px;
        background: rgba(0, 0, 0, 0.25);
    }
    .em-sizes button {
        width: 32px;
        height: 28px;
        padding: 0;
        border: 0;
        border-radius: 999px;
        background: transparent;
        font-size: 12px;
        font-weight: 700;
        color: rgba(244, 242, 250, 0.7);
    }
    .em-sizes button.on {
        background: rgba(255, 255, 255, 0.16);
        color: #fff;
    }
    .em-empty {
        flex: none;
        margin: 6px 0;
        font-size: 13px;
        color: rgba(244, 242, 250, 0.64);
    }
    .em-upload-btn,
    .em-delete {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        flex: none;
        height: 40px;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        font-size: 14px;
        font-weight: 600;
    }
    .em-upload-btn {
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
    }
    .em-delete {
        align-self: flex-start;
        background: rgba(224, 83, 60, 0.18);
        color: #f7a48f;
    }
</style>
