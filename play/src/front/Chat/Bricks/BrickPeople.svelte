<script lang="ts">
    import { onDestroy } from "svelte";
    import { readable, type Readable } from "svelte/store";
    import LL from "../../../i18n/i18n-svelte";
    import FriendAvatar from "../Components/UserList/FriendAvatar.svelte";
    import { createLayerPictures } from "../Components/UserList/LayerPictures";
    import {
        friendsStore,
        ownRequestsStore,
        relationshipsStore,
        type OwnRequest,
        type Relationship,
    } from "../Stores/FriendsStore";
    import type { PersonProfile } from "./Meet";

    /**
     * Under a Brick's answer about someone ("Who is Lina?"): what they show the one asking, and "Ask to meet". How the
     * two stand is read live where the friends list knows it, so an old card never offers what is already done.
     */
    export let people: PersonProfile[];
    /** The answer these cards sit under was deleted: they go with it. */
    export let deleted: Readable<boolean> = readable(false);
    /** "Ask to meet": sends the person's own words. */
    export let onAsk: (person: PersonProfile) => Promise<unknown>;
    export let onMessage: (person: PersonProfile) => void;
    /** "Say yes" to a request of theirs, also one answered "Not now" that no list shows any more. Resolves to why not. */
    export let onAccept: (person: PersonProfile) => Promise<string | undefined>;

    const pictureOf = createLayerPictures();
    let asked = new Set<string>();
    // The card that follows can be turned down, so the button comes back after the same wait a card gives a tap
    const ASK_AGAIN_MS = 10_000;
    const timers: ReturnType<typeof setTimeout>[] = [];
    onDestroy(() => timers.forEach(clearTimeout));
    let accepting = new Set<string>();
    let problems = new Map<string, string>();

    // The card keeps what was true when it was written. Someone missing from the list is "none" again only when
    // you ended it yourself or the friendship is gone: a request of yours that just disappears may be a block,
    // which is never shown, and their request answered "Not now" is in no list either
    function standingOf(
        person: PersonProfile,
        listed: Relationship | undefined,
        own: OwnRequest | undefined,
        loaded: boolean
    ): Relationship | PersonProfile["relationship"] {
        if (listed) return listed;
        if (own === "sent") return "request_sent";
        if (own === "over") return "none";
        return loaded && person.relationship === "friends" ? "none" : person.relationship;
    }
    $: standings = new Map(
        people.map((person) => [
            person.uuid,
            standingOf(
                person,
                $relationshipsStore.get(person.uuid),
                $ownRequestsStore.get(person.uuid),
                $friendsStore.status === "ready"
            ),
        ])
    );

    async function accept(person: PersonProfile) {
        accepting = new Set(accepting).add(person.uuid);
        problems.delete(person.uuid);
        const problem = await onAccept(person).catch((error) => {
            console.error("Could not say yes", error);
            return undefined;
        });
        if (problem) problems.set(person.uuid, problem);
        problems = new Map(problems);
        accepting.delete(person.uuid);
        accepting = new Set(accepting);
    }

    function again(uuid: string) {
        asked.delete(uuid);
        asked = new Set(asked);
    }

    async function ask(person: PersonProfile) {
        asked = new Set(asked).add(person.uuid);
        try {
            await onAsk(person);
            timers.push(setTimeout(() => again(person.uuid), ASK_AGAIN_MS));
        } catch (error) {
            console.error("Could not ask to meet", error);
            again(person.uuid);
        }
    }
</script>

<div class="people" data-testid="brickPeople" hidden={$deleted}>
    {#each $deleted ? [] : people as person (person.uuid)}
        {@const relationship = standings.get(person.uuid)}
        <article class="person" data-testid={`brickPerson-${person.name}`}>
            <header class="head">
                <FriendAvatar size="face" picture={pictureOf({ uuid: person.uuid, characterTextures: person.look })} />
                <div class="who">
                    <b class="name" dir="auto">{person.name}</b>
                    {#if person.sharedWorld}
                        <span class="small" dir="auto">{$LL.chat.meet.alsoIn({ world: person.sharedWorld })}</span>
                    {/if}
                </div>
            </header>
            {#if person.bio}<p class="bio" dir="auto">{person.bio}</p>{/if}
            {#if person.links.length > 0}
                <div class="chips">
                    {#each person.links as link, at (at)}
                        <a class="chip" href={link.url} target="_blank" rel="noopener noreferrer" dir="auto"
                            >{link.label}</a
                        >
                    {/each}
                </div>
            {/if}
            {#if person.places.length > 0}
                <div class="chips">
                    <span class="small">{$LL.chat.meet.beenTo()}</span>
                    {#each person.places as place, at (at)}
                        <span class="chip" dir="auto">{place}</span>
                    {/each}
                </div>
            {/if}
            {#if relationship === "friends"}
                <button
                    type="button"
                    class="act quiet"
                    data-testid="brickPersonMessage"
                    on:click={() => onMessage(person)}>{$LL.chat.meet.message()}</button
                >
            {:else if relationship === "request_sent"}
                <span class="small state">{$LL.chat.meet.sent()}</span>
            {:else if relationship === "request_received"}
                <span class="small state" dir="auto">{$LL.chat.meet.askedYou({ name: person.name })}</span>
                {#if problems.has(person.uuid)}
                    <span class="small state" role="alert" dir="auto">{problems.get(person.uuid)}</span>
                {/if}
                <button
                    type="button"
                    class="act u-cta"
                    disabled={accepting.has(person.uuid)}
                    data-testid="brickPersonSayYes"
                    on:click={() => accept(person)}>{$LL.chat.meet.sayYes()}</button
                >
            {:else if relationship === "none" && (person.canAsk || person.relationship !== "none")}
                <button
                    type="button"
                    class="act u-cta"
                    disabled={asked.has(person.uuid)}
                    data-testid="brickPersonAsk"
                    on:click={() => ask(person)}>{$LL.chat.meet.askToMeet()}</button
                >
            {:else if relationship === "none"}
                <span class="small state" dir="auto">{$LL.chat.meet.closed({ name: person.name })}</span>
            {/if}
        </article>
    {/each}
</div>

<style>
    /* Under the answer, in line with its words */
    .people[hidden] {
        display: none;
    }
    .people {
        display: flex;
        flex-direction: column;
        gap: 8px;
        max-width: 340px;
        margin: 2px 16px 8px 52px;
    }
    :global([dir="rtl"]) .people {
        margin: 2px 52px 8px 16px;
    }
    .person {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 12px;
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.06);
        color: #fff;
        overflow-wrap: anywhere;
    }
    .head {
        display: flex;
        align-items: center;
        gap: 10px;
    }
    .who {
        display: flex;
        flex-direction: column;
        min-width: 0;
    }
    .name {
        font-size: 15px;
        line-height: 20px;
    }
    .small {
        font-size: 12px;
        color: rgba(255, 255, 255, 0.62);
    }
    .bio {
        margin: 0;
        font-size: 13px;
        line-height: 19px;
    }
    .chips {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
    }
    .chip {
        padding: 3px 10px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.1);
        font-size: 12px;
        color: #fff;
        text-decoration: none;
    }
    .state {
        text-align: center;
    }
    .act {
        display: flex;
        align-items: center;
        justify-content: center;
        min-height: 44px;
        margin: 0;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        font: inherit;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .act.quiet {
        background: rgba(255, 255, 255, 0.1);
    }
    .act:disabled {
        opacity: 0.6;
        cursor: default;
    }
    .act:focus-visible,
    .chip:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
</style>
