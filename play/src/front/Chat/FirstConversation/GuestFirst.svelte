<script lang="ts">
    import { onDestroy } from "svelte";
    import { openModal } from "svelte-modals";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import MainModal from "../../Components/Modal/MainModal.svelte";
    import RoomTimeline from "../Components/Room/RoomTimeline.svelte";
    import GuestBrickSignIn from "../Bricks/GuestBrickSignIn.svelte";
    import type { GuestBrickChatRoom } from "../Bricks/GuestBrickChatRoom";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import { selectedRoomStore } from "../Stores/SelectRoomStore";
    import { carryUnsentOf } from "../Stores/CarriedAttachments";
    import { continueChat, resolveContact } from "./open";
    import { roomPicture } from "./guestFirst";
    import type { Contact } from "./link";
    import { IconChevronLeft, IconChevronRight, IconMapPin } from "@wa-icons";

    /**
     * A guest's chat with Universe's Brick before they are in the room (approved mock): the room in one row with "Enter as
     * a guest", and the chat under it. No name, avatar or camera is asked here: entering asks them, as before. Nothing of
     * the map is loaded and no room is joined.
     */
    export let contact: Contact;
    export let go: () => void;

    const place = gameManager.currentStartedRoom;
    $: placeName = place.roomName || $LL.chat.brick.guest.thisRoom();
    $: rtl = $locale.startsWith("ar");

    let chat: GuestBrickChatRoom | undefined;
    let picture: string | undefined;
    let left = false;

    async function open() {
        selectedRoomStore.set(undefined);
        try {
            const found = await resolveContact(contact);
            // Without the Brick there is nothing to wait for here: on to the room, as before.
            if (typeof found !== "object" || !("room" in found) || !(await botApiService.guestBrickAvailable())) {
                enter(false);
                return;
            }
            if (left) return;
            chat = found.room as GuestBrickChatRoom;
            selectedRoomStore.set(chat);
        } catch (error) {
            console.warn("Could not open the Brick for guests", error);
            enter(false);
        }
    }

    // What was typed or attached here and not sent always comes along into the room, in the chat's message box there.
    // What was said comes along unless they go to talk to a person; a chat with nothing does not open over the map.
    // A file or voice note still uploading counts as said, and goes into the chat's message box if it fails.
    function enter(bringChat: boolean) {
        if (left) return;
        left = true;
        const open = chat;
        const said = bringChat && !!(open?.current()?.lines.length || open?.uploading);
        // The message box closes with this screen and says then whether it still held something
        if (open) carryUnsentOf(open.id, said ? undefined : () => void continueChat(open));
        if (open && said) void continueChat(open);
        else selectedRoomStore.set(undefined);
        go();
    }

    const signIn = () => openModal(GuestBrickSignIn);

    onDestroy(() => (left = true));
    void roomPicture(place.wamUrl).then((found) => (picture = found));
    void open();
</script>

<!-- The map's own dialog host is not up yet: dialogs opened from this screen show here. -->
<MainModal />

<div class="guest-first ph-no-capture" dir={rtl ? "rtl" : "ltr"} data-testid="guestFirst">
    <div class="place">
        <button type="button" class="about" data-testid="guestFirstPlace" on:click={() => enter(true)}>
            <span class="picture" aria-hidden="true">
                {#if picture}
                    <img src={picture} alt="" draggable="false" />
                {:else}
                    <IconMapPin font-size="22" />
                {/if}
            </span>
            <span class="words">
                <span class="name">
                    <bdi>{placeName}</bdi>
                    {#if rtl}<IconChevronLeft font-size="14" />{:else}<IconChevronRight font-size="14" />{/if}
                </span>
                <span class="open">{$LL.chat.brick.guest.openToGuests()}</span>
            </span>
        </button>
        <button
            type="button"
            class="u-cta m-0 flex h-11 shrink-0 items-center justify-center rounded-full px-5 text-sm font-bold"
            data-testid="guestFirstEnter"
            on:click={() => enter(true)}>{$LL.chat.brick.guest.enter()}</button
        >
    </div>
    <section>
        <span class="handle" aria-hidden="true" />
        {#if chat}
            <RoomTimeline
                room={chat}
                onLeave={() => enter(true)}
                guestFirst={{ placeName, enter: () => enter(false), signIn }}
            />
        {:else}
            <div class="opening" role="status">{$LL.chat.loader()}</div>
        {/if}
    </section>
</div>

<style>
    .guest-first {
        position: fixed;
        inset: 0;
        z-index: 30;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
        padding: calc(env(safe-area-inset-top) + 8px) 8px 0;
        background: #181829;
        color: white;
        pointer-events: auto;
        font-family: Inter, system-ui, sans-serif;
    }
    .place,
    section {
        width: min(100%, 720px);
    }
    .place {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px;
        border: 1px solid rgba(167, 139, 250, 0.28);
        border-radius: 18px;
        background: #1f1d31;
    }
    .about {
        display: flex;
        min-width: 0;
        flex: 1;
        align-items: center;
        gap: 10px;
        border: 0;
        margin: 0;
        padding: 0;
        background: none;
        color: inherit;
        font: inherit;
        text-align: start;
        cursor: pointer;
    }
    .picture {
        display: grid;
        place-items: center;
        flex: none;
        width: 46px;
        height: 46px;
        overflow: hidden;
        border-radius: 12px;
        background: #ffffff12;
    }
    .picture img {
        width: 100%;
        height: 100%;
        object-fit: cover;
    }
    .words {
        display: flex;
        min-width: 0;
        flex-direction: column;
    }
    .name {
        display: flex;
        min-width: 0;
        align-items: center;
        gap: 4px;
        font-size: 14px;
        font-weight: 700;
    }
    .name bdi {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .open {
        font-size: 12px;
        color: rgba(255, 255, 255, 0.7);
    }
    section {
        display: flex;
        flex: 1;
        min-height: 0;
        flex-direction: column;
        border-radius: 24px 24px 0 0;
        background: linear-gradient(170deg, #2a2838, #191920);
        padding-bottom: env(safe-area-inset-bottom);
        overflow: hidden;
    }
    .handle {
        flex: none;
        width: 48px;
        height: 5px;
        margin: 9px auto 3px;
        border-radius: 5px;
        background: #ffffff40;
    }
    .opening {
        margin: auto;
    }
    /* A short phone: no drag handle and the choices keep their names only, so Brick's hello stays in view above
       them. The classes are doubled to outweigh the card's own scoped rules. */
    @media (max-height: 700px) {
        .handle {
            display: none;
        }
        section :global(.ask.ask) {
            gap: 6px;
            margin-bottom: 6px;
            padding: 8px 10px;
        }
        section :global(.ask-options.ask-options) {
            gap: 4px;
        }
        section :global(button.ask-choice.ask-choice) {
            min-height: 44px;
            padding-block: 4px;
        }
        section :global(.ask-choice-line.ask-choice-line) {
            display: none;
        }
    }
</style>
