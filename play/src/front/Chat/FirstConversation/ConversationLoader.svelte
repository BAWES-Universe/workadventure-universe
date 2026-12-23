<script lang="ts">
    import type { ComponentType } from "svelte";
    import type { Game } from "../../Phaser/Game/Game";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import { isGuestBrickContact } from "./guestFirst";
    import type { Contact } from "./link";

    export let game: Game;
    export let contact: Contact;
    export let go: () => void;
    // A guest's chat with Universe's Brick has its own screen: the room's row, and the way in.
    export let load: () => Promise<{ default: ComponentType }> = () =>
        isGuestBrickContact(contact) && !localUserStore.isLogged()
            ? import("./GuestFirst.svelte")
            : import("./Conversation.svelte");
    const view = load();
    const mapWords = () => (document.documentElement.dir === "rtl" ? "اذهب إلى الخريطة" : "Go to the map");
</script>

<!-- The way to the map is there while the screen's code is still coming, not only when it failed to come. -->
{#await view}
    <button type="button" class="fixed inset-0 z-50 pointer-events-auto bg-black text-white" on:click={go}
        >{mapWords()}</button
    >
{:then loaded}
    <!-- Another chat starts the screen afresh. -->
    {#key contact}
        <svelte:component this={loaded.default} {game} {contact} {go} />
    {/key}
{:catch}
    <button type="button" class="fixed inset-0 z-50 pointer-events-auto bg-black text-white" on:click={go}
        >{mapWords()}</button
    >
{/await}
