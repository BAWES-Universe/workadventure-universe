<script lang="ts">
    import { AvailabilityStatus } from "@workadventure/messages";
    import { getContext, hasContext } from "svelte";
    import { readable } from "svelte/store";
    import type { Readable } from "svelte/store";
    import highlightWords from "highlight-words";
    import type {
        ChatRoom,
        ChatRoomMembershipManagement,
        ChatRoomModeration,
        ChatRoomNotificationControl,
    } from "../../Connection/ChatConnection";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { chatSearchBarValue } from "../../Stores/ChatStore";
    import { selectedRoomStore } from "../../Stores/SelectRoomStore";
    import Avatar from "../Avatar.svelte";
    import TopRowAvatar from "../TopRow/TopRowAvatar.svelte";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import type { PictureStore } from "../../../Stores/PictureStore";
    import {
        NAME_BY_CHAT_ID_CONTEXT,
        PERSON_COLOUR_CONTEXT,
        WOKA_BY_CHAT_ID_CONTEXT,
        personName,
        personPicture,
    } from "../../Stores/ChatUserWokaStore";
    import { requestChatPerson } from "../../Stores/ChatPeopleLookup";
    import type { PersonColourOf } from "../../Stores/ChatUserWokaStore";
    import PreviewWords from "../PreviewWords.svelte";
    import EncryptionBadge from "../EncryptionBadge.svelte";
    import { formatTypingLine } from "../TopRow/TopRowSummary";
    import { formatRowTime, formatUnreadCount, normalizeTimestamp, toPlainText } from "../OneList/OneListOrder";
    import { minuteClock } from "../OneList/MinuteClock";
    import StatusDot from "../Status/StatusDot.svelte";
    import { chatStatusStore } from "../Status/ChatStatusStore";
    import { OFFLINE_GREY, statusDotColour } from "../Status/ChatStatus";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import { brickPicture, myBricksByChatId } from "../../Bricks/MyBricksStore";
    import { ownBrickInChat } from "../../Bricks/Brick";
    import { brickHello } from "../../Bricks/BrickHello";
    import { homeNavShownStore } from "../../../Home/HomePanelStore";
    import { moodOf } from "../../../Home/Mood";
    import { onlineByChatIdStore } from "../../../Home/People";
    import { previewLine } from "./MessageActions/messageActions";
    import RoomMenu from "./RoomMenu/RoomMenu.svelte";
    import { IconBellOff, IconMapPin } from "@wa-icons";

    export let room: ChatRoom & ChatRoomMembershipManagement & ChatRoomModeration & ChatRoomNotificationControl;

    let hasUnreadMessage = room.hasUnreadMessages;
    let roomName = room.name;
    let isEncrypted = room.isEncrypted;
    const areNotificationsMuted = room.areNotificationsMuted;
    const unreadCount = room.unreadNotificationCount;
    const typingMembers = room.typingMembers;
    const messages = room.messages;
    const members = room.members;

    // Direct chats show the other person's woka, picked the same way as inside the chat.
    const wokaByChatId: Readable<Map<string, PictureStore>> = hasContext(WOKA_BY_CHAT_ID_CONTEXT)
        ? getContext(WOKA_BY_CHAT_ID_CONTEXT)
        : readable(new Map<string, PictureStore>());
    const nameByChatId: Readable<Map<string, string>> = hasContext(NAME_BY_CHAT_ID_CONTEXT)
        ? getContext(NAME_BY_CHAT_ID_CONTEXT)
        : readable(new Map<string, string>());
    const colourOf: Readable<PersonColourOf> = hasContext(PERSON_COLOUR_CONTEXT)
        ? getContext(PERSON_COLOUR_CONTEXT)
        : readable(() => undefined);
    const myChatId = localUserStore.getChatId();
    // A chat whose one other member is one of the person's own Bricks is that Brick's chat from its first moment, whatever type
    // or name the chat server gives it while it is made (its name is then the Brick's raw chat address): it is named and
    // pictured as the Brick. A chat with anyone else keeps the rules it had.
    $: ownBrickChat = ownBrickInChat(
        $members.map((member) => member.id),
        myChatId,
        $myBricksByChatId
    );
    $: partnerId =
        room.type === "direct" || ownBrickChat !== undefined
            ? $members.find((member) => member.id !== myChatId)?.id
            : undefined;
    // Someone outside the world is asked of Orbit (once), for their Woka and the name they go by.
    $: requestChatPerson(partnerId);
    // The dot on a direct chat's woka: the same status the chat header and People show for them.
    // Followed when the same chat row turns into a direct chat (its type is refreshed under the same id).
    $: partnerStatus = room.type === "direct" ? chatStatusStore(room) : undefined;
    $: statusDot = $partnerStatus ? statusDotColour($partnerStatus, $LL) : undefined;
    $: partnerWoka = ownBrickChat
        ? brickPicture(ownBrickChat.characterTextureId)
        : partnerId
        ? personPicture($wokaByChatId, partnerId, room.pictureStore)
        : undefined;
    // A direct chat is titled with the name the other person goes by in Universe, else the chat room's name.
    $: title = ownBrickChat
        ? ownBrickChat.name
        : room.type === "direct"
        ? personName($nameByChatId, partnerId, $roomName)
        : $roomName;

    $: chunks = highlightWords({
        text: title.match(/\[\d*]/) ? title.substring(0, title.search(/\[\d*]/)) : title,
        query: $chatSearchBarValue,
    });

    // With the home's tabs a chat says where the other one is, when they are in a room one may know of, and how they are.
    $: online = $homeNavShownStore && room.type === "direct" ? $onlineByChatIdStore.get(partnerId ?? "") : undefined;
    $: place = online?.place?.name;
    $: availability = online?.availability ?? readable(undefined);
    $: quietDot = $homeNavShownStore && statusDot === OFFLINE_GREY ? undefined : statusDot;
    $: dot = online
        ? moodOf($availability, $LL).color
        : $homeNavShownStore && ownBrickChat?.enabled
        ? moodOf(AvailabilityStatus.ONLINE, $LL).color
        : quietDot;

    $: isSelected = $selectedRoomStore?.id === room.id;

    $: typingLine = formatTypingLine(
        $typingMembers.map((member) => member.name),
        {
            one: $LL.chat.topRow.typingOne,
            two: $LL.chat.topRow.typingTwo,
            many: $LL.chat.topRow.typingMany,
            someone: $LL.chat.topRow.someone(),
        }
    );

    $: latestMessage = $messages.length > 0 ? $messages[$messages.length - 1] : undefined;
    $: latestMessageContent = latestMessage?.content;
    $: latestMessageText =
        latestMessage && $latestMessageContent
            ? toPlainText(
                  previewLine(latestMessage.type, $latestMessageContent, {
                      photo: $LL.chat.messageActions.photo(),
                      photos: (count) => $LL.chat.messageActions.photos({ count }),
                      files: (count) => $LL.chat.messageActions.files({ count }),
                      video: $LL.chat.messageActions.video(),
                      voice: $LL.chat.messageActions.voice(),
                      audio: $LL.chat.messageActions.audio(),
                  })
              )
            : "";
    // In a DM the other person's name is the row's title already: only "You:" is worth saying.
    $: latestMessageSender = latestMessage
        ? latestMessage.isMyMessage
            ? $LL.chat.topRow.you()
            : room.type === "direct"
            ? undefined
            : latestMessage.sender?.username ?? $LL.chat.topRow.someone()
        : undefined;
    // Your own Brick's chat with nothing written yet keeps its hello under its name, as before the chat existed (#1995)
    $: ownBrick = partnerId ? $myBricksByChatId.get(partnerId) : undefined;
    $: preview = latestMessageText
        ? latestMessageText
        : ownBrick && $messages.length === 0
        ? brickHello(ownBrick.name, $LL, gameManager.getPlayerName(), ownBrick.hello)
        : "";

    // `lastMessageTimestamp` is a plain getter: read it again whenever the messages change.
    function timestampAfter(changedMessages: readonly unknown[]): number {
        return changedMessages ? normalizeTimestamp(room.lastMessageTimestamp) : 0;
    }
    $: timestamp = timestampAfter($messages);
    $: timeLabel = formatRowTime(timestamp, $minuteClock, $locale, {
        justNow: $LL.chat.oneList.justNow(),
        minutes: (count) => $LL.chat.oneList.minutesShort({ count }),
        yesterday: $LL.chat.oneList.yesterday(),
        clock: $homeNavShownStore,
    });
</script>

<div
    class="chat-row group/chatItem relative text-md m-0 flex gap-3 flex-row items-center min-h-14 ps-2 pe-2 py-2 rounded-xl hover:bg-white/10 transition-colors hover:!cursor-pointer cursor-pointer w-full"
    class:bg-white={isSelected}
    class:bg-opacity-10={isSelected}
    class:chat-open={isSelected}
    class:chat-unread={$hasUnreadMessage}
    on:click={() => selectedRoomStore.set(room)}
    on:keyup={() => selectedRoomStore.set(room)}
    role="button"
    tabindex="0"
    aria-current={isSelected ? "true" : undefined}
    data-testid={$roomName}
>
    <div class="chat-pic relative shrink-0">
        {#if room.type === "direct" || ownBrickChat}
            <!-- Their woka: live while they're in Universe, else the one saved as their chat picture. -->
            <TopRowAvatar
                pictureStore={partnerWoka ?? room.pictureStore}
                name={title}
                color={$colourOf(partnerId, title)}
                size="lg"
                ring={false}
            />
            {#if dot}
                <StatusDot color={dot} />
            {/if}
        {:else}
            <Avatar
                pictureStore={room.pictureStore}
                fallbackName={$roomName}
                size="lg"
                letters={$homeNavShownStore ? 2 : 1}
            />
        {/if}

        {#if $isEncrypted}
            <EncryptionBadge atTop={!!statusDot} />
        {/if}
    </div>
    <div class="m-0 flex min-w-0 flex-1 flex-col text-start">
        <div class="flex min-w-0 items-baseline gap-2">
            <div class="chat-name min-w-0 grow truncate">
                {#each chunks as chunk (chunk.key)}
                    <span
                        class="{chunk.match ? 'text-light-blue' : ''} {$hasUnreadMessage
                            ? 'text-white font-bold'
                            : 'text-white/85'} cursor-default text-sm">{chunk.text}</span
                    >
                {/each}
                {#if place}
                    <span class="chat-place" title={$LL.home.people.in({ room: place })}
                        ><IconMapPin font-size="13" aria-hidden="true" />{place}</span
                    >
                {/if}
            </div>
            {#if timeLabel}
                <span
                    class="chat-time shrink-0 text-[11px] {$hasUnreadMessage
                        ? 'text-secondary-400 font-semibold'
                        : 'text-white/50'}"
                    data-testid="roomRowTime">{timeLabel}</span
                >
            {/if}
        </div>
        <div class="chat-line flex min-w-0 items-center gap-2 text-xs text-white/60">
            {#if typingLine}
                <span class="min-w-0 grow truncate" data-testid="roomRowPreview"
                    ><span class="text-secondary-400">{typingLine}…</span></span
                >
            {:else}
                <PreviewWords
                    who={latestMessageText ? latestMessageSender : undefined}
                    words={preview}
                    testId="roomRowPreview"
                />
            {/if}
            {#if $areNotificationsMuted}
                <IconBellOff font-size="12" class="shrink-0 opacity-50" aria-label={$LL.chat.oneList.muted()} />
            {/if}
            {#if $hasUnreadMessage}
                {#if $unreadCount > 0}
                    <span
                        class="chat-count shrink-0 min-w-5 h-5 px-1.5 rounded-full {$areNotificationsMuted
                            ? 'bg-white/30'
                            : 'u-badge'} text-white text-[11px] font-bold flex items-center justify-center"
                        data-testid="roomRowUnread"
                        aria-label={$LL.chat.areaRow.unread({ count: $unreadCount })}
                        >{formatUnreadCount($unreadCount)}</span
                    >
                {:else}
                    <span class="flex shrink-0 items-center justify-center h-5 w-5 relative">
                        <span class="rounded-full bg-secondary-200 h-2 w-2 motion-safe:animate-ping absolute" />
                        <span class="rounded-full bg-secondary-200 h-1.5 w-1.5 absolute" />
                    </span>
                {/if}
            {/if}
        </div>
    </div>
    <span class="chat-menu contents"><RoomMenu {room} /></span>
</div>
