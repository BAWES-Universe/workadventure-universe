<script lang="ts">
    import { derived } from "svelte/store";
    import type { Readable } from "svelte/store";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import TopRowAvatar from "../../Components/TopRow/TopRowAvatar.svelte";
    import type { BrickCard } from "../Brick";
    import { brickPicture } from "../BrickLookPicture";
    import { joinNames, parsePeople } from "./Team";

    /**
     * The header of a team chat: the Brick, and who reads it. The names are everyone Orbit says is in the Brick, asked
     * again when the people of the room change. Tapping it opens the Brick's page.
     */
    export let brick: BrickCard;
    /** The room's people: one coming, going or being taken out means the Brick's people may have changed. */
    export let members: readonly { id: string; membership: Readable<string> }[];
    export let onOpen: () => void;

    let names: string[] = [];
    let namesOf: string | undefined;
    let asked = 0;

    async function readNames(brickId: string) {
        const mine = ++asked;
        try {
            const people = parsePeople(await botApiService.getBrickPeople(brickId));
            if (mine !== asked || !people) return;
            names = people.people.filter((person) => !person.invited).map((person) => person.name);
        } catch (error) {
            console.warn("Could not read who is in a Brick", error);
        }
    }

    $: standing = derived(
        members.map((member) => member.membership),
        (memberships: string[]) => members.map((member, at) => `${member.id} ${memberships[at]}`).join()
    );

    function follow(brickId: string, _standing: string) {
        // Another Brick's names never show under this one while they are read
        if (brickId !== namesOf) names = [];
        namesOf = brickId;
        readNames(brickId).catch((error) => console.error(error));
    }

    $: follow(brick.id, $standing);
</script>

<button type="button" class="title" data-testid="teamChatTitle" on:click={onOpen}>
    <span class="flex shrink-0" aria-hidden="true">
        <TopRowAvatar
            pictureStore={brickPicture(brick.characterTextureId)}
            name={brick.name}
            color="#8629fc"
            ring={false}
        />
    </span>
    <span class="flex min-w-0 flex-col">
        <span class="truncate text-md font-bold leading-5" data-testid="roomName">{brick.name}</span>
        {#if names.length > 0}
            <span class="truncate text-xs text-white/60" data-testid="teamChatSees"
                >{$LL.chat.brick.team.seeThis({ names: joinNames(names, $locale) })}</span
            >
        {/if}
    </span>
</button>

<style>
    .title {
        display: flex;
        min-width: 0;
        max-width: 100%;
        min-height: 44px;
        align-items: center;
        gap: 10px;
        margin: 0;
        padding: 4px 8px 4px 4px;
        border: 0;
        border-radius: 12px;
        background: transparent;
        color: #fff;
        font: inherit;
        text-align: start;
        cursor: pointer;
    }
    .title:hover {
        background: rgba(255, 255, 255, 0.08);
    }
</style>
