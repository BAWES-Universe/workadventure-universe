<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { openDirectChatRoom } from "../../Chat/Utils";
    import { closeHomeSheet } from "../../Home/HomeSheets";
    import { usersByRoomStore, whoIsHereStore } from "../../Stores/WhoIsHereStore";
    import Face from "./Face.svelte";
    import { IconMessage } from "@wa-icons";

    /** The Bricks that live in the room on screen. Anyone may talk to them. */

    $: bricks = ($usersByRoomStore?.get($whoIsHereStore.roomUrl)?.users ?? []).filter((user) => user.isBot);

    function write(chatId: string) {
        closeHomeSheet();
        openDirectChatRoom(chatId).catch((error: unknown) => console.error("Could not open the chat", error));
    }
</script>

{#if bricks.length > 0}
    <section aria-label={$LL.home.place.bricksHere(bricks.length)} data-testid="roomBricks">
        <div class="uh-sh">
            <h3>{$LL.home.place.bricksInRoom()}</h3>
            <span class="uh-count q">{bricks.length}</span>
        </div>
        {#each bricks as brick (brick.chatId || brick.uuid || brick.username)}
            <button
                type="button"
                class="uh-row k"
                disabled={!brick.chatId}
                data-testid="roomBrick"
                on:click={() => write(brick.chatId)}
            >
                <Face person={{ woka: [], picture: brick.pictureStore, online: true }} />
                <span class="uh-grow uh-t1">{brick.username ?? ""}</span>
                <IconMessage font-size="21" aria-hidden="true" />
            </button>
        {/each}
    </section>
{/if}
