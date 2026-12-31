<script lang="ts">
    import { EventType } from "matrix-js-sdk";
    import { derived, readable } from "svelte/store";
    import { locale } from "../../../i18n/i18n-svelte";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import type { ChatRoom, ChatRoomMembershipManagement } from "../Connection/ChatConnection";
    import { MatrixChatConnection } from "../Connection/Matrix/MatrixChatConnection";
    import { friendsStore } from "../Stores/FriendsStore";
    import { accessFor } from "./CallDoorAccess";
    import { acceptedDirectChat, isCurrentChat, showAllow } from "./CallDoorRules";
    import { doorWords } from "./CallDoorWords";
    import { callSettings, privateCall, updateCalls } from "./PrivateCallStore";
    import { IconPhoneCall } from "@wa-icons";

    // Keyed by chat in the timeline. An outgoing first message or an unaccepted invite cannot grant access.
    export let room: ChatRoom & ChatRoomMembershipManagement;
    export let chatId: string;
    export let uuid: string | undefined = undefined;
    export let name: string;

    const messages = room.messages;
    const myMembership = room.myMembership;
    const members = derived(
        room.members,
        (people, set) => {
            if (people.length === 0) {
                set([]);
                return;
            }
            return derived(
                people.map((person) => person.membership),
                (states) => people.map((person, index) => ({ id: person.id, membership: states[index] }))
            ).subscribe(set);
        },
        [] as { id: string; membership: string }[]
    );

    const origin = readable<{ me?: string; sender?: string }>({}, (set) => {
        const connection = gameManager.chatConnection;
        if (!(connection instanceof MatrixChatConnection)) return;
        let stale = false;
        connection.clientPromise
            .then((client) => {
                const chat = client.getRoom(room.id);
                if (!chat || stale) return;
                const sender =
                    chat.getDMInviter() ?? chat.currentState.getStateEvents(EventType.RoomCreate, "")?.getSender();
                set({ me: client.getUserId() ?? undefined, sender });
            })
            .catch(() => undefined);
        return () => {
            stale = true;
        };
    });

    let saving = false;
    let failed = false;
    $: words = doorWords($locale);
    $: accepted =
        $myMembership === "join" &&
        acceptedDirectChat(room.type === "direct", $origin.me, chatId, $origin.sender, $members) &&
        $messages.some((message) => !message.isMyMessage && message.sender?.chatId === chatId);
    $: friend = $friendsStore.status !== "ready" || $friendsStore.list.friends.some((f) => f.chatId === chatId);
    $: access = accessFor(accepted && !friend ? chatId : undefined);
    $: offer = showAllow($access.check, $callSettings?.callFrom, accepted, false, friend);

    function allow() {
        if (saving || !offer) return;
        saving = true;
        updateCalls("allow", chatId)
            .catch(() => false)
            .then((saved) => {
                failed = !saved;
                saving = false;
            })
            .catch(() => undefined);
    }
</script>

{#if isCurrentChat($privateCall, uuid, chatId)}
    <div class="live" role="status" dir={$locale === "ar-SA" ? "rtl" : "ltr"}>
        <IconPhoneCall font-size="16" color="#83e8ad" aria-hidden="true" />
        {$locale === "ar-SA" ? "مكالمة خاصة، الآن" : "Private call, now"}
    </div>
{:else if offer}
    <aside class="consent" dir={$locale === "ar-SA" ? "rtl" : "ltr"}>
        <div>{words.accepted}</div>
        <div>{words.cannotCall(name)}</div>
        <button type="button" on:click={allow} disabled={saving} data-testid="allow-private-calls">
            <IconPhoneCall font-size="16" aria-hidden="true" />
            {words.allow}
        </button>
        {#if failed}<p role="status">{words.failed}</p>{/if}
    </aside>
{/if}

<style>
    .live {
        align-self: center;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 14px;
        margin: 8px auto;
        border-radius: 18px;
        font-size: 13px;
        color: #f7f5fb;
        background: #ffffff10;
    }
    .consent {
        align-self: center;
        max-width: calc(100% - 32px);
        margin: 8px auto;
        padding: 12px 18px;
        border-radius: 16px;
        text-align: center;
        overflow-wrap: anywhere;
        color: rgb(255 255 255 / 80%);
        background: rgb(255 255 255 / 5%);
        font-size: 13px;
        line-height: 1.5;
    }
    button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        min-height: 44px;
        min-width: 44px;
        margin: 8px 0 0;
        padding: 0 16px;
        border: 1px solid rgb(255 255 255 / 15%);
        border-radius: 24px;
        background: rgb(255 255 255 / 7%);
        color: white;
        font: inherit;
        font-weight: 600;
    }
    button:hover {
        background: rgb(255 255 255 / 15%);
    }
    button:focus-visible {
        outline: 2px solid #c4b5fd;
    }
</style>
