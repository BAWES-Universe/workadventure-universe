<script lang="ts">
    import type { Words } from "../../../i18n/dailyPublishing";
    import { loadProfile, type Item } from "./api";
    import ProfilePins from "./ProfilePins.svelte";

    export let userId: string;
    export let read: typeof loadProfile = loadProfile;
    export let words: Words;
    export let onOpen: (item: Item) => void;
    export let byPerson = false;

    // This is a fresh read even when the owner previews their own profile.
    let attempt = 0;
</script>

{#key attempt}
    {#await read(userId)}
        <progress aria-label={words.profilePins} />
    {:then result}
        {#if result.pins.length}
            <ProfilePins pins={result.pins} {words} {onOpen} {byPerson} />
        {:else}
            <p>{words.unavailable}</p>
        {/if}
    {:catch}
        <p role="alert">{words.failed}</p>
        <button type="button" class="u-menu-row" on:click={() => attempt++}>{words.retry}</button>
    {/await}
{/key}
