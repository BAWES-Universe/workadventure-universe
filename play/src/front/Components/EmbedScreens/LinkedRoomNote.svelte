<script lang="ts">
    import { LL, locale } from "../../../i18n/i18n-svelte";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { insideMeetingRoomsStore, mapAreasChangedStore } from "../../Stores/MeetingRoomLinksStore";
    import { linkedRooms, meetingRooms } from "../MapEditor/meetingLinks";
    import { IconLink } from "@wa-icons";

    /** The names of the rooms that share a call with the meeting rooms we stand in. */
    function linkedNames(inside: ReadonlySet<string>, unnamed: string, _changes: number): string[] {
        if (inside.size === 0) return [];
        const areas = gameManager.tryGetCurrentGameScene()?.getGameMap().getGameMapAreas()?.getAreas();
        const rooms = meetingRooms(areas?.values() ?? []);
        const names = new Map<string, string>();
        for (const own of rooms.filter((room) => inside.has(room.propertyId))) {
            for (const other of linkedRooms(rooms, { id: own.propertyId, roomName: own.callName })) {
                if (!inside.has(other.propertyId)) names.set(other.areaId, other.name || unnamed);
            }
        }
        return [...names.values()];
    }

    $: names = linkedNames($insideMeetingRoomsStore, $LL.mapEditor.edit.areas.unnamed(), $mapAreasChangedStore);
</script>

{#if names.length > 0}
    <!-- Whoever is in a linked room is told that the call reaches further than these walls. -->
    <div class="pointer-events-none flex-none flex justify-center px-3 py-2">
        <div
            class="u-surface flex items-center gap-2 max-w-full rounded-full py-2 ps-3 pe-4 text-sm font-semibold text-white"
            role="status"
            data-testid="linked-room-note"
        >
            <IconLink class="flex-none" font-size="17" aria-hidden="true" />
            <span>
                {$LL.mapEditor.properties.livekitRoomProperty.talksWith({
                    rooms: new Intl.ListFormat($locale, { style: "long", type: "conjunction" }).format(names),
                })}
            </span>
        </div>
    </div>
{/if}
