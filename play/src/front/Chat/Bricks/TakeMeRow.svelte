<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import { get } from "svelte/store";
    import LL from "../../../i18n/i18n-svelte";
    import { findWorldUser } from "../../Components/ActionsMenu/personCardModel";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { visitingWith } from "./BrickVisit";
    import { matchingPlaces, placeNames, takeMeQuery } from "./TakeMePlaces";
    import { IconMapPin } from "@wa-icons";

    /**
     * The places to tap above the message box while the person writes "Take me to " to their Brick that walks beside them:
     * the named places of this room. A tap sends the whole sentence.
     */
    export let brickId: string;
    export let message: string;

    const dispatch = createEventDispatcher<{ pick: string }>();

    /** The room's places, only while this Brick stands here on a visit: it can walk the person nowhere otherwise. */
    function placesHere(id: string): string[] {
        const scene = gameManager.getCurrentGameScene();
        const uuid = `bot-${id}`;
        const brick = [...scene.MapPlayersByKey.values()].find((player) => player.userUuid === uuid);
        if (!brick) return [];
        const tags = findWorldUser(get(scene.allUsersInWorldStore), uuid, brick.userId)?.tags;
        if (!visitingWith(tags)) return [];
        return placeNames(scene.getGameMapFrontWrapper().getAreas()?.values() ?? []);
    }

    $: starter = $LL.chat.brick.takeMeStart();
    $: query = takeMeQuery(message, starter);
    $: places = query === undefined ? [] : matchingPlaces(placesHere(brickId), query);
</script>

{#if places.length > 0}
    <div class="take-me" role="group" aria-label={starter.trim()} data-testid="takeMePlaces">
        {#each places as place (place)}
            <button type="button" class="chip" on:click={() => dispatch("pick", `${starter}${place}`)}>
                <IconMapPin font-size="16" aria-hidden="true" />
                <span>{place}</span>
            </button>
        {/each}
    </div>
{/if}

<style>
    .take-me {
        display: flex;
        flex: none;
        gap: 8px;
        width: 100%;
        padding: 6px 16px;
        overflow-x: auto;
        scrollbar-width: none;
    }
    .chip {
        display: flex;
        flex: none;
        align-items: center;
        gap: 8px;
        max-width: 80%;
        min-height: 36px;
        margin: 0;
        padding: 0 16px;
        border: 1px solid rgba(167, 139, 250, 0.35);
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.05);
        color: #fff;
        font-size: 13.5px;
        font-weight: 700;
        cursor: pointer;
    }
    .chip span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .chip :global(svg) {
        flex: none;
        color: #c4b5fd;
    }
    .chip:hover {
        background: rgba(255, 255, 255, 0.1);
    }
    .chip:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: -2px;
    }
</style>
