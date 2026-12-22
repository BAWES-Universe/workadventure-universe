<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import FriendAvatar from "../Components/UserList/FriendAvatar.svelte";
    import { createLayerPictures } from "../Components/UserList/LayerPictures";
    import { relationshipsStore } from "../Stores/FriendsStore";
    import type { PersonProfile } from "./Meet";

    /**
     * Under a Brick's answer about someone ("Who is Lina?"): what they show the one asking, and "Ask to meet". How the
     * two stand is read live where the friends list knows it, so an old card never offers what is already done.
     */
    export let people: PersonProfile[];
    /** "Ask to meet": sends the person's own words. */
    export let onAsk: (person: PersonProfile) => Promise<unknown>;
    export let onMessage: (person: PersonProfile) => void;

    const pictureOf = createLayerPictures();
    let asked = new Set<string>();

    async function ask(person: PersonProfile) {
        asked = new Set(asked).add(person.uuid);
        try {
            await onAsk(person);
        } catch (error) {
            console.error("Could not ask to meet", error);
            asked.delete(person.uuid);
            asked = new Set(asked);
        }
    }
</script>

<div class="people" data-testid="brickPeople">
    {#each people as person (person.uuid)}
        {@const relationship = $relationshipsStore.get(person.uuid) ?? person.relationship}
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
                    {#each person.links as link (link.url)}
                        <a class="chip" href={link.url} target="_blank" rel="noopener noreferrer" dir="auto"
                            >{link.label}</a
                        >
                    {/each}
                </div>
            {/if}
            {#if person.places.length > 0}
                <div class="chips">
                    <span class="small">{$LL.chat.meet.beenTo()}</span>
                    {#each person.places as place (place)}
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
            {:else if relationship === "none" && person.canAsk}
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
