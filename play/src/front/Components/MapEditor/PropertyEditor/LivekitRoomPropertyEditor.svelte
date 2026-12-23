<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import type { LivekitRoomPropertyData } from "@workadventure/map-editor";
    import { openModal } from "svelte-modals";
    import { v4 as uuid } from "uuid";
    import { LL, locale } from "../../../../i18n/i18n-svelte";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import { mapAreasChangedStore } from "../../../Stores/MeetingRoomLinksStore";
    import Select from "../../Input/Select.svelte";
    import { isRestrictedArea, linkedRooms, meetingRooms, roomNameToTalkWith } from "../meetingLinks";
    import type { MeetingRoom } from "../meetingLinks";
    import PropertyEditorBase from "./PropertyEditorBase.svelte";
    import LivekitRoomConfigEditor from "./LivekitRoomConfigEditor.svelte";
    import { IconUsersGroup } from "@wa-icons";

    export let property: LivekitRoomPropertyData;
    export let hasHighlightProperty: boolean;
    export let shouldDisableDisableChatButton: boolean;
    let livekitConfigModalOpened = false;

    const dispatch = createEventDispatcher<{
        change: undefined;
        close: undefined;
        highlightAreaOnEnter: undefined;
    }>();

    function mapAreas() {
        return [...(gameManager.tryGetCurrentGameScene()?.getGameMap().getGameMapAreas()?.getAreas().values() ?? [])];
    }

    // Read again when this setting changes, and when anyone changes an area of the map.
    function readLinks(current: LivekitRoomPropertyData, _changes: number) {
        const areas = mapAreas();
        const rooms = meetingRooms(areas);
        const own = areas.find((area) => area.properties.some((candidate) => candidate.id === current.id));
        return {
            others: rooms.filter((room) => room.propertyId !== current.id),
            linked: linkedRooms(rooms, current),
            own: {
                name: own?.name.trim() ?? "",
                restricted: own !== undefined && isRestrictedArea(own),
            },
        };
    }
    $: links = readLinks(property, $mapAreasChangedStore);

    function list(rooms: Pick<MeetingRoom, "name">[], language: string, unnamed: string): string {
        return new Intl.ListFormat(language, { style: "long", type: "conjunction" }).format(
            rooms.map((room) => room.name || unnamed)
        );
    }
    $: unnamed = $LL.mapEditor.edit.areas.unnamed();
    $: options = [
        { value: "", label: $LL.mapEditor.properties.livekitRoomProperty.onlyThisArea() },
        ...links.others.map((room) => ({ value: room.areaId, label: room.name || unnamed })),
    ];

    // A link between a room anyone can walk into and a private one lets the first hear the second.
    $: group = links.linked.length > 0 ? [links.own, ...links.linked] : [];
    $: openRooms = group.filter((room) => !room.restricted);
    $: restrictedRooms = group.filter((room) => room.restricted);

    function onTalksWithChange(event: Event) {
        const areaId = (event.currentTarget as HTMLSelectElement).value;
        property.roomName = roomNameToTalkWith(meetingRooms(mapAreas()), property, areaId, uuid);
        property = property;
        dispatch("change");
    }

    function OpenPopup() {
        openModal(LivekitRoomConfigEditor, {
            visibilityValue: livekitConfigModalOpened,
            config: property.livekitRoomConfig,
            livekitRoomAdminTag: property.livekitRoomAdminTag,
            shouldDisableDisableChatButton: shouldDisableDisableChatButton,
            onSave: (config) => {
                property.livekitRoomConfig = structuredClone(config);
                property.livekitRoomAdminTag = config.livekitRoomAdminTag;
                dispatch("change");
            },
        });
        livekitConfigModalOpened = true;
    }
</script>

<PropertyEditorBase
    on:close={() => {
        dispatch("close");
    }}
>
    <span slot="header" class="flex justify-center items-center">
        <IconUsersGroup font-size="18" class="mr-2" />
        {$LL.mapEditor.properties.livekitRoomProperty.label()}
    </span>
    <span slot="content">
        <div class="value-input">
            <Select
                id="talksWith"
                dataTestId="talksWith"
                label={$LL.mapEditor.properties.livekitRoomProperty.talksWithLabel()}
                value={links.linked[0]?.areaId ?? ""}
                {options}
                onChange={onTalksWithChange}
            />
            {#if links.linked.length > 0}
                <p class="talks-help" data-testid="talksWith-help">
                    {$LL.mapEditor.properties.livekitRoomProperty.talksWithHelp({
                        rooms: list(links.linked, $locale, unnamed),
                    })}
                </p>
            {/if}
            {#if openRooms.length > 0 && restrictedRooms.length > 0}
                <p class="talks-warning" role="alert" data-testid="talksWith-warning">
                    {$LL.mapEditor.properties.livekitRoomProperty.openPrivateWarning({
                        open: list(openRooms, $locale, unnamed),
                        restricted: list(restrictedRooms, $locale, unnamed),
                    })}
                </p>
            {/if}
        </div>
        <button
            class=" w-full mt-4 btn bg-transparent rounded-md hover:!bg-white/10 transition-all border !border-white py-2"
            on:click={OpenPopup}
            data-testid="livekitRoomMoreOptionsButton"
        >
            {$LL.mapEditor.properties.livekitRoomProperty.moreOptionsLabel()}
        </button>
        {#if !hasHighlightProperty}
            <button
                class=" btn btn-sm btn-light btn-ghost w-full"
                on:click={() => {
                    dispatch("highlightAreaOnEnter");
                }}
            >
                {$LL.mapEditor.properties.livekitRoomProperty.highlightAreaOnEnter()}
            </button>
        {/if}
    </span>
</PropertyEditorBase>

<style lang="scss">
    button {
        flex: 1 1 0px;
        border: 1px solid grey;
        margin-bottom: 0.5em;
    }
    button:hover {
        background-color: rgb(77 75 103);
    }
    .talks-help {
        margin: 6px 0 0;
        font-size: 0.8125rem;
        line-height: 1.45;
        color: rgba(255, 255, 255, 0.6);
    }
    .talks-warning {
        margin: 8px 0 0;
        padding: 10px 12px;
        border: 1px solid rgba(251, 191, 36, 0.4);
        border-radius: 12px;
        background: rgba(251, 191, 36, 0.1);
        font-size: 0.875rem;
        line-height: 1.45;
    }
    .value-switch {
        display: flex;
        width: 100%;
        margin-bottom: 0.5em;
        margin-top: 0.5em;
        align-items: center;
        height: 2.5em;
    }
</style>
