<script lang="ts">
    import { derived, get } from "svelte/store";
    import type { Readable } from "svelte/store";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import TopRowAvatar from "../../Components/TopRow/TopRowAvatar.svelte";
    import type { BrickCard } from "../Brick";
    import { brickPicture } from "../BrickLookPicture";
    import { joinNames, parsePeople } from "./Team";

    /**
     * The header of a team chat: the Brick, and who reads it. The names are everyone Orbit says is in the Brick, asked
     * again when the people of the room change, and with them anyone else who is still in the room. Tapping it opens the
     * Brick's page.
     */
    export let brick: BrickCard;
    /** The room's people: one coming, going or being taken out means the Brick's people may have changed. */
    export let members: readonly { id: string; name: Readable<string>; membership: Readable<string> }[];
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

    /**
     * Who is in the room besides those named. Only looked for when more people are in it, or invited, than the Brick has:
     * someone's chat name can differ from their name in the Brick, and that alone never names them twice. A named person
     * who has left the room does not count for anyone still in it.
     */
    function othersIn(_standing: string, named: string[]): string[] {
        const people = members.filter(
            (member) =>
                !member.id.startsWith(`@bot_${brick.id}:`) && ["join", "invite"].includes(get(member.membership))
        );
        const present = new Set(people.map((member) => get(member.name)));
        const left = new Set(members.filter((member) => !people.includes(member)).map((member) => get(member.name)));
        const expected = named.filter((name) => present.has(name) || !left.has(name)).length;
        if (named.length === 0 || people.length <= expected) return [];
        const unmatched = [...named];
        return people.flatMap((member) => {
            if (get(member.membership) !== "join") return [];
            const name = get(member.name);
            const at = unmatched.indexOf(name);
            if (at < 0) return [name];
            unmatched.splice(at, 1);
            return [];
        });
    }

    $: readers = [...names, ...othersIn($standing, names)];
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
        {#if readers.length > 0}
            <span class="truncate text-xs text-white/60" data-testid="teamChatSees"
                >{$LL.chat.brick.team.seeThis({ names: joinNames(readers, $locale) })}</span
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
