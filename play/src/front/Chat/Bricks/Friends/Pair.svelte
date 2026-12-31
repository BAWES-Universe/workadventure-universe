<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import { locale } from "../../../../i18n/i18n-svelte";
    import { storedWokaStore } from "../../Stores/StoredWokaStore";
    import FriendAvatar from "../../Components/UserList/FriendAvatar.svelte";
    import BrickPicture from "../BrickPicture.svelte";
    import type { Brick, Person } from "./FriendAsk";
    import { words } from "./words";
    const dispatch = createEventDispatcher<{ pick: string }>();
    export let self: Person;
    export let other: Person;
    export let mine: Brick | undefined;
    export let theirs: Brick | null;
    export let ending = false;
    export let options: Brick[] = [];
    export let choice = "";
    $: w = words($locale);
    $: myFace = storedWokaStore(self.characterTextures);
    $: theirFace = storedWokaStore(other.characterTextures);
</script>

<div class="pair">
    <span class="face" title={self.name ?? w.me}><FriendAvatar picture={myFace} size="face" /></span>
    <span class="brick" title={mine?.name ?? w.brick}>
        <BrickPicture look={mine?.characterTextureId} size={34} />
        {#if options.length > 1}
            <select aria-label={w.choose} value={choice} on:change={(e) => dispatch("pick", e.currentTarget.value)}>
                {#each options as option (option.id)}
                    <option value={option.id}>{option.name}</option>
                {/each}
            </select>
            <span class="change" aria-hidden="true">⌄</span>
        {/if}
    </span>
    <svg
        viewBox="0 0 24 24"
        width="24"
        height="24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
    >
        {#if ending}
            <path d="M3 3l18 18M9 15l6-6M7 8l-3 3a5 5 0 0 0 7 7l2-2M11 6l2-2a5 5 0 0 1 7 7l-2 2" />
        {:else}
            <path d="M21 7H3l4-4M3 17h18l-4 4" />
        {/if}
    </svg>
    <span class="brick" title={theirs?.name ?? w.brick}
        ><BrickPicture look={theirs?.characterTextureId} size={34} /></span
    >
    <span class="face" title={other.name ?? w.friend}><FriendAvatar picture={theirFace} size="face" /></span>
</div>

<style>
    .pair {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: clamp(3px, 3vw, 16px);
        color: #c5b8ff;
        margin-block: 5px;
    }
    .brick,
    .face {
        margin: 0;
        display: grid;
        place-items: center;
        width: 44px;
        height: 44px;
        border-radius: 50%;
        background: #1e3b5d;
        position: relative;
        flex: none;
    }
    .face {
        overflow: hidden;
        background: #4a3568;
    }
    select {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        opacity: 0;
        cursor: pointer;
    }
    .brick:focus-within {
        outline: 2px solid #c5b8ff;
        outline-offset: 3px;
    }
    .change {
        position: absolute;
        inset-inline-end: 0;
        bottom: 0;
        pointer-events: none;
        background: #4d407a;
        color: white;
        border-radius: 50%;
        width: 17px;
        text-align: center;
        font: bold 15px/17px system-ui;
    }
</style>
