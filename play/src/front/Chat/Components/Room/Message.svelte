<script lang="ts">
    import type { ComponentType } from "svelte";
    import { createEventDispatcher, getContext, hasContext, setContext } from "svelte";
    import { derived, get, readable } from "svelte/store";
    import type { Readable } from "svelte/store";
    import type { PictureStore } from "../../../Stores/PictureStore";
    import { PERSON_COLOUR_CONTEXT, WOKA_BY_CHAT_ID_CONTEXT, personPicture } from "../../Stores/ChatUserWokaStore";
    import type { PersonColourOf } from "../../Stores/ChatUserWokaStore";
    import type { ChatMessage, ChatMessageType, DeleteState } from "../../Connection/ChatConnection";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import TopRowAvatar from "../TopRow/TopRowAvatar.svelte";
    import { selectedChatMessageToEdit } from "../../Stores/ChatStore";
    import { ProximityChatMessage } from "../../Connection/Proximity/ProximityChatRoom";
    import LinkPreview from "../../LinkPreview/LinkPreview.svelte";
    import ReplyCards from "../../Bots/ReplyCards/ReplyCards.svelte";
    import { previewRepeatsACard } from "../../Bots/ReplyCards/replyCardLinks";
    import { messageCardTaps } from "../../Bots/ReplyCards/cardTaps";
    import BotRoomCard from "../../Bots/BotRoomCard.svelte";
    import BrickTellCard from "../../Bots/BrickTellCard.svelte";
    import CheckMessageItems from "../../Bricks/CheckMessageItems.svelte";
    import BotStepsLine from "../../Bots/BotStepsLine.svelte";
    import BotAnswersCard from "../../Bots/BotAnswersCard.svelte";
    import BrickWorkCard from "../../Bricks/BrickWorkCard.svelte";
    import BrickWorkedWith from "../../Bricks/BrickWorkedWith.svelte";
    import ArtifactCardView from "../../../Artifacts/ArtifactCardView.svelte";
    import SpokenReplyControl from "../Bots/SpokenReplyControl.svelte";
    import { readArtifactLine } from "../../../Artifacts/artifactCard";
    import { bodyShownWithCard, previewedLinkOf } from "../../LinkPreview/ChatLinkKind";
    import { roomLinkOfChat } from "../../LinkPreview/roomLinkOfChat";
    import MessageOptions from "./MessageOptions.svelte";
    import MessageImage from "./Message/MessageImage.svelte";
    import MessageText from "./Message/MessageText.svelte";
    import MessageFile from "./Message/MessageFile.svelte";
    import MessageAudioFile from "./Message/MessageAudioFile.svelte";
    import MessageVideoFile from "./Message/MessageVideoFile.svelte";
    import MessageGallery from "./Message/MessageGallery.svelte";
    import MessageForwarded from "./Message/MessageForwarded.svelte";
    import { MESSAGE_SENDER_CONTEXT, type MessageSenderInfo } from "./Message/messageSenderContext";
    import MessageEdition from "./MessageEdition.svelte";
    import MessageReactions from "./MessageReactions.svelte";
    import MessageIncoming from "./Message/MessageIncoming.svelte";
    import MessageOutcoming from "./Message/MessageOutcoming.svelte";
    import MessageActionMenu from "./MessageActions/MessageActionMenu.svelte";
    import QuotedMessage from "./MessageActions/QuotedMessage.svelte";
    import { messageGestures } from "./MessageActions/messageGestures";
    import { availableActions, hasAnyAction, replyTo } from "./MessageActions/availableActions";
    import { flashMessage } from "./Details/Pins";
    import { drawEveryHeldMessage } from "./DrawnMessages";
    import { chatTime } from "./MessageTime";
    import {
        IconAlertTriangle,
        IconArrowBackUp,
        IconInfoCircle,
        IconLoader2,
        IconMicrophoneOn,
        IconPaperclip,
        IconTrash,
    } from "@wa-icons";

    export let message: ChatMessage;
    export let replyDepth = 0;
    /** First message of its run (see MessageRuns): it shows the name, the time and the face. */
    export let runStart = true;
    /** Words the game shows itself (a Brick's hello, #1995): drawn as a message, with nothing to do to it. */
    export let plain = false;
    export let checkSender: string | undefined = undefined;
    export let computerRenewsAt: string | undefined = undefined;

    let messageRef: HTMLDivElement | undefined;
    let bubbleRef: HTMLDivElement | undefined;
    let menuOpen = false;
    let barOpen = false;
    let barRef: HTMLDivElement | undefined;
    /** "side": next to the bubble, in the empty space toward the middle of the chat. "above": over its inner top corner. */
    let barPlacement: "side" | "above" = "side";
    /**
     * Forward's arrow is in the bar only where the bar still has room for it (as wide as the bar was without it). Where it has not, Forward is the first
     * row of "More" instead, so the bar is never wider than it was and never reaches past the row.
     */
    let forwardInBar = true;
    const actions = availableActions(message);
    /** One bar button and the gap before it. */
    const BAR_BUTTON_WIDTH = 31;

    function placeBar() {
        if (!barRef || !bubbleRef || !messageRef) return;
        const row = messageRef.getBoundingClientRect();
        const bubble = bubbleRef.getBoundingClientRect();
        const room = isMyMessage ? bubble.left - row.left : row.right - bubble.right;
        // The width of the bar with neither Forward's arrow nor "More" in it, whichever of them are showing now, so the answer does not change with what is shown
        const arrow = barRef.querySelector<HTMLElement>('[data-testid="forwardMessageButton"]');
        const more = barRef.querySelector<HTMLElement>('[data-testid="messageMoreButton"]');
        const base = barRef.offsetWidth - (arrow ? BAR_BUTTON_WIDTH : 0) - (more ? BAR_BUTTON_WIDTH : 0);
        // "More" is there for the other actions, or for Forward when its arrow has no room: the same width either way
        const { forward, copyText, pin, edit, delete: remove } = get(actions);
        const moreWithoutForward = copyText !== undefined || pin !== undefined || edit || remove;
        const compact = base + (moreWithoutForward || forward ? BAR_BUTTON_WIDTH : 0);
        const full = base + (forward ? BAR_BUTTON_WIDTH : 0) + (moreWithoutForward ? BAR_BUTTON_WIDTH : 0);
        barPlacement = room >= compact + 12 ? "side" : "above";
        forwardInBar = barPlacement === "side" && room >= full + 12;
    }
    let swipeProgress = 0;

    // Senders show their woka, picked the same way as in the chat list.
    const wokaByChatId: Readable<Map<string, PictureStore>> = hasContext(WOKA_BY_CHAT_ID_CONTEXT)
        ? getContext(WOKA_BY_CHAT_ID_CONTEXT)
        : readable(new Map<string, PictureStore>());
    // In a direct chat, on their colour from People.
    const colourOf: Readable<PersonColourOf> = hasContext(PERSON_COLOUR_CONTEXT)
        ? getContext(PERSON_COLOUR_CONTEXT)
        : readable(() => undefined);

    const dispatch = createEventDispatcher<{
        updateMessageBody: { id: string };
    }>();

    const {
        id,
        sender,
        isMyMessage,
        date,
        content,
        quotedMessage,
        isQuotedMessage,
        type,
        isDeleted,
        isModified,
        reactions,
    } = message;

    // File cards say who sent the file.
    setContext<MessageSenderInfo>(MESSAGE_SENDER_CONTEXT, {
        name: sender?.username,
        isMine: isMyMessage,
        messageId: id,
        sentAt: date ?? undefined,
        brickDirect: message.brickDirect === true,
    });

    $: senderPicture = personPicture($wokaByChatId, sender?.chatId, sender?.pictureStore) ?? readable(undefined);
    $: senderColour = $colourOf(sender?.chatId, sender?.username);
    // The label over a run: the name for others, the time for everyone. The full date shows on hover.
    $: showLabel = runStart && replyDepth === 0 && !isQuotedMessage && !messageFromSystem;
    $: shownTime = date ? chatTime(date, $locale) : "";
    $: fullDate =
        date?.toLocaleString($locale, {
            weekday: "long",
            day: "numeric",
            month: "long",
            year: "numeric",
            hour: "numeric",
            minute: "2-digit",
        }) ?? "";

    const updateMessageBody = () => {
        dispatch("updateMessageBody", {
            id: message.id,
        });
    };

    const messageFromSystem = type === "incoming" || type === "outcoming";
    // A proximity message whose conversation ended before its upload finished: shown here, never sent.
    const notSent = message instanceof ProximityChatMessage && message.notSent === true;

    const messageType: { [key in ChatMessageType]: ComponentType } = {
        image: MessageImage as ComponentType,
        text: MessageText as ComponentType,
        file: MessageFile as ComponentType,
        audio: MessageAudioFile as ComponentType,
        video: MessageVideoFile as ComponentType,
        gallery: MessageGallery as ComponentType,
        incoming: MessageIncoming as ComponentType,
        outcoming: MessageOutcoming as ComponentType,
        proximity: MessageText as ComponentType,
    };

    // A bot's steps line (#1545) is drawn without a bubble and takes no replies or reactions
    const steps = message.steps ?? readable(undefined);
    $: isSteps = $steps !== undefined && replyDepth === 0 && !isQuotedMessage;
    // The card of a change to how much a Brick says is its own surface: no bubble around it, no replies or reactions
    const answers = message.answers ?? readable(undefined);
    $: isAnswers = $answers !== undefined && replyDepth === 0 && !isQuotedMessage;

    // A message still on its way to the chat server (words written while a Brick's chat was being made): faded until it is there
    const sending = message.sending ?? readable(false);
    // Mine that the chat server did not take: "Not sent" with Try again and Delete, and nothing else to do with it
    const unsent = message.unsent;
    $: showNotSentLine = unsent !== undefined && !$sending;
    // A delete on its way ("Deleting…") or one that did not go through ("Couldn't delete" with Try again)
    const deleteState = message.deleteState ?? readable<DeleteState | undefined>(undefined);
    $: deleting = $deleteState?.kind === "deleting" ? $deleteState : undefined;
    $: deleteFailed = $deleteState?.kind === "failed" ? $deleteState : undefined;

    $: actionable =
        !plain &&
        !unsent &&
        !isSteps &&
        !isAnswers &&
        replyDepth === 0 &&
        !isQuotedMessage &&
        !$isDeleted &&
        !messageFromSystem &&
        ($selectedChatMessageToEdit === null || $selectedChatMessageToEdit.id !== id) &&
        hasAnyAction($actions);
    $: if (!actionable) menuOpen = false;

    function openMenu() {
        if (!actionable || !bubbleRef) return;
        menuOpen = true;
    }

    /** Tapping a quote scrolls to the message it quotes, if it is loaded, and flashes it. */
    async function jumpToQuoted() {
        if (!quotedMessage) return;
        const quotedId = quotedMessage.id;
        const find = () => document.querySelector(`[data-event-id="${CSS.escape(quotedId)}"]`);
        // Loaded but not drawn yet (a long chat that just opened draws its older messages a little later).
        if (!find()) await drawEveryHeldMessage();
        const target = find();
        if (target instanceof HTMLElement) flashMessage(target);
    }

    // An encrypted Matrix message only learns whether it is an image, a file… once decrypted, which updates its content.
    $: mentionedHere =
        ($content?.mentionsMe === true || message.mentionsMe === true) &&
        replyDepth === 0 &&
        !isQuotedMessage &&
        !$isDeleted &&
        !$isModified;
    $: contentType = $content ? message.type : type;
    // A gallery in a chat that keeps one message per file (direct, group, Brick chats) is kept about one picture wide, so a send of
    // several files is not a block as wide as the chat; nearby chat's gallery keeps the width of its bubble.
    $: galleryProps = contentType === "gallery" && !(message instanceof ProximityChatMessage) ? { capped: true } : {};

    // A Brick's reply with cards (reply cards): drawn for a message that is neither edited nor deleted and
    // whose words are still the ones the cards were written for. "Show as text" turns this one reply back into its words, on this device only.
    let showAsText = false;
    // What the cards' buttons did lives here, not in the cards: showing the reply as text and back draws them again
    const cardTaps = messageCardTaps();
    $: replyCards = message.replyCards;
    $: cardsBody = replyCards ? replyCards.segments.map((segment) => segment.text).join("") : undefined;
    $: cardsDrawn =
        replyCards?.hasCards === true &&
        !showAsText &&
        !$isDeleted &&
        !$isModified &&
        replyDepth === 0 &&
        !isQuotedMessage &&
        contentType === "text" &&
        $content?.body === cardsBody;
    // The toggle is offered only where the cards can be drawn: a top-level message that is not quoted
    $: cardsAvailable =
        replyCards?.hasCards === true &&
        !$isDeleted &&
        !$isModified &&
        replyDepth === 0 &&
        !isQuotedMessage &&
        contentType === "text" &&
        $content?.body === cardsBody;

    // A card's words ask no outside site for anything (reply cards, F9): for a reply that carries cards, drawn or not, a
    // preview comes only from the words around them. An edited one gets none.
    $: previewBody =
        message.wordsOutsideCards === undefined ? $content?.body : $isModified ? "" : message.wordsOutsideCards;
    $: repeatsACard = replyCards ? previewRepeatsACard(previewBody, replyCards.segments) : false;

    // A text message with a link gets a card under it.
    // A bot's artifact is a card, not text: from the field of its direct message, or from the line it put in nearby chat.
    $: artifactCard = $isDeleted
        ? undefined
        : message.artifact ?? readArtifactLine($content?.body, sender?.isBot === true);
    $: hasLinkCard = replyDepth === 0 && !isQuotedMessage && (contentType === "text" || contentType === "proximity");
    // A video or app link that ends the message is shown by its card, not as a long address. Only what is shown
    // changes: the message keeps its link for copying, replies and bots.
    // Some messages (images, files, deleted ones, some bots') come without a text body: they are shown as they are.
    const shownContent = derived(content, (value) =>
        // A reply with cards keeps every link in its words: the one at the end may be a card's, which gets no card below
        value && typeof value.body === "string" && message.wordsOutsideCards === undefined
            ? { ...value, body: bodyShownWithCard(value.body) }
            : value
    );
    // Show the same renewal words as Usage only while the event's allowance period is current.
    function renewalDate(at: string | undefined): Readable<Date | undefined> {
        const now = new Date();
        const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
        if (at !== next.toISOString()) return readable(undefined);
        return readable<Date | undefined>(next, (set) => {
            let timer: ReturnType<typeof setTimeout>;
            const refresh = () => {
                const remaining = next.getTime() - Date.now();
                if (remaining <= 0) set(undefined);
                else timer = setTimeout(refresh, Math.min(remaining, 2 ** 31 - 1));
            };
            refresh();
            return () => clearTimeout(timer);
        });
    }
    const noRenewal = readable<Date | undefined>(undefined);
    $: renewal = computerRenewsAt ? renewalDate(computerRenewsAt) : noRenewal;
    $: renewalText =
        $renewal && !$isDeleted && !$isModified && !$content?.forwarded && !isMyMessage && !plain
            ? $LL.chat.brick.usage.renews({
                  day: $renewal.toLocaleDateString($locale.startsWith("en") ? "en-GB" : $locale, {
                      day: "numeric",
                      month: "short",
                      calendar: "gregory",
                      timeZone: "UTC",
                  }),
                  time: $renewal.toLocaleTimeString($locale, {
                      hour: "numeric",
                      minute: "2-digit",
                      timeZone: "UTC",
                      timeZoneName: "short",
                  }),
              })
            : undefined;
    $: shownBody = typeof $shownContent?.body === "string" ? $shownContent.body.trim() : "";

    // A room link that is the whole message is its card, with no bubble behind it, as an artifact is. Under a quote or a
    // "forwarded" line, and while its words are edited or did not go out, it stays in the bubble those need.
    $: bareRoomCard =
        hasLinkCard &&
        shownBody === "" &&
        !artifactCard &&
        !cardsDrawn &&
        roomLinkOfChat(previewedLinkOf(previewBody ?? "") ?? "") !== undefined &&
        !message.roomLink &&
        !message.voiceReply &&
        !message.brickWork &&
        !quotedMessage &&
        !$content?.forwarded &&
        !$isDeleted &&
        !deleting &&
        !deleteFailed &&
        !notSent &&
        !showNotSentLine &&
        $selectedChatMessageToEdit?.id !== id;

    const reactionsWithUsers = derived(
        [reactions, ...Array.from(reactions.values()).map((reaction) => reaction.users)],
        ([$reactions, ...$users]) => {
            return Array.from($reactions.values()).filter((reaction) => reaction.users.size > 0);
        }
    );
</script>

<!-- Hovering only decides where the hover bar goes; the bar's buttons are reachable with the keyboard. -->
<!-- svelte-ignore a11y-no-static-element-interactions -->
<div
    id="message"
    tabindex="-1"
    class={`${isMyMessage && "self-end flex-row-reverse relative"} ${
        messageFromSystem && "justify-center"
    } select-text block-user-action messageContainer items-center`}
    class:menu-open={menuOpen}
    class:bar-open={barOpen}
    class:top-level={replyDepth === 0}
    class:mentions-me={mentionedHere}
    data-testid={mentionedHere ? "mentionedRow" : undefined}
    bind:this={messageRef}
    on:mouseenter={placeBar}
    on:focusin={placeBar}
>
    <div
        use:messageGestures={{
            onOpenMenu: openMenu,
            onSwipeReply: actionable && $actions.reply ? () => replyTo(message) : undefined,
            onSwipeProgress: (progress) => (swipeProgress = progress),
            disabled: !actionable,
        }}
        style={replyDepth === 0 ? "max-width: calc( 100% - 50px );" : "padding-left: 0"}
        class="message-grid container-grid justify-start overflow-visible relative {replyDepth === 0
            ? 'max-w-[calc(100% - 100px)]'
            : ''} {isMyMessage ? 'justify-end grid-container-inverted pe-4' : 'justify-start ps-3'}"
    >
        {#if showLabel}
            <div class="messageHeader" class:mine={isMyMessage} data-testid="messageLabel">
                {#if !isMyMessage}
                    <span class="messageHeader-name">{sender?.username ?? ""}</span>
                {/if}
                <time class="messageHeader-time" datetime={date?.toISOString()} title={fullDate}>{shownTime}</time>
                {#if message.spoken}
                    <!-- Said out loud to a voice bot: a small mic mark beside the time -->
                    <span
                        class="messageHeader-spoken"
                        role="img"
                        aria-label={$LL.chat.voiceDraft.said()}
                        data-testid="spokenMark"
                    >
                        <IconMicrophoneOn font-size="13" />
                    </span>
                {/if}
            </div>
        {/if}

        {#if (!isMyMessage || isQuotedMessage) && sender !== undefined && replyDepth === 0}
            <!-- Not "avatar": that design-system class paints a grey 40px square behind the round woka. -->
            <!-- Once per run: later messages keep its width so they line up. -->
            <div class="sender-avatar" class:run-continued={!runStart}>
                <TopRowAvatar
                    pictureStore={senderPicture}
                    name={sender?.username ?? ""}
                    color={senderColour}
                    size="xs"
                    ring={false}
                />
            </div>
        {/if}

        {#if actionable && $actions.reply}
            <span
                class="swipe-reply"
                style="opacity: {swipeProgress}; transform: translateY(-50%) scale({0.6 + swipeProgress * 0.4});"
                aria-hidden="true"
            >
                <IconArrowBackUp font-size={14} />
            </span>
        {/if}

        <div
            bind:this={bubbleRef}
            class:lifted={menuOpen}
            class:sending={$sending}
            aria-busy={$sending}
            class:steps-line={isSteps}
            class="message rounded-md
                    {$isDeleted && !isMyMessage && !messageFromSystem && replyDepth === 0 ? 'bg-white/10' : ''}
                    {$isDeleted && isMyMessage && !messageFromSystem && replyDepth === 0 ? 'bg-white/10' : ''}
                    {!isMyMessage &&
            !messageFromSystem &&
            !$isDeleted &&
            !isSteps &&
            !isAnswers &&
            !artifactCard &&
            !bareRoomCard &&
            replyDepth === 0
                ? 'bg-contrast'
                : ''}
                    {isMyMessage &&
            !messageFromSystem &&
            !$isDeleted &&
            !artifactCard &&
            !bareRoomCard &&
            replyDepth === 0 &&
            !notSent
                ? 'u-bubble-mine'
                : ''}
                    {notSent ? 'message-not-sent bg-white/5 border border-dashed border-white/20' : ''}
                    {deleteFailed && !$isDeleted ? 'delete-failed border border-dashed border-danger-400/60' : ''}
                    {showNotSentLine ? 'send-failed border border-dashed border-danger-400/60' : ''}
                    {$reactionsWithUsers.length > 0 && !$isDeleted && replyDepth === 0 ? 'mb-4 p-0.5' : ''}
                    {!isQuotedMessage ? 'my' : ''}"
        >
            {#if deleting}
                <p
                    class="py-2 px-2 m-0 text-xs flex items-center italic gap-2 opacity-70"
                    data-testid="messageDeleting"
                    aria-live="polite"
                >
                    <IconLoader2 font-size={12} class="animate-spin" />
                    {deleting.total > 1
                        ? $LL.chat.deletingFiles({ done: deleting.done, total: deleting.total })
                        : $LL.chat.deleting()}
                </p>
            {:else if $isDeleted}
                <p class="py-2 px-2 m-0 text-xs flex items-center italic gap-2 opacity-50">
                    <IconTrash font-size={12} />
                    {$LL.chat.messageDeleted()}
                </p>
            {:else if $selectedChatMessageToEdit !== null && $selectedChatMessageToEdit.id === id}
                <MessageEdition message={$selectedChatMessageToEdit} />
            {:else}
                {#if replyDepth > 0}
                    <div class="px-2 pt-1 text-xxs font-bold">{isMyMessage ? "You" : sender?.username}</div>
                {/if}
                {#if quotedMessage && replyDepth === 0}
                    <QuotedMessage
                        message={quotedMessage}
                        onJump={() => jumpToQuoted().catch((error) => console.error(error))}
                    />
                {/if}

                {#if isSteps}
                    <BotStepsLine {steps} />
                {:else if isAnswers}
                    <BotAnswersCard
                        {answers}
                        undo={message.undoAnswers && (() => message.undoAnswers?.() ?? Promise.resolve())}
                    />
                {:else if !notSent}
                    {#if $content?.forwarded && !isQuotedMessage && replyDepth === 0}
                        <MessageForwarded forwarded={$content.forwarded} part="label" />
                    {/if}
                    {#if artifactCard}
                        <div class="artifact-card-holder">
                            <ArtifactCardView
                                card={artifactCard}
                                makerName={sender?.username}
                                mine={isMyMessage}
                                senderUuid={sender?.uuid}
                            />
                        </div>
                    {:else if cardsDrawn && replyCards}
                        <ReplyCards
                            segments={replyCards.segments}
                            {content}
                            botName={sender?.username ?? ""}
                            messageId={id}
                            taps={cardTaps}
                            on:updateMessageBody={updateMessageBody}
                        />
                        <!-- A link in the words around the cards, which a card may already show -->
                        {#if !repeatsACard}
                            <LinkPreview
                                body={previewBody}
                                mine={isMyMessage}
                                alone={false}
                                brick={message.brickDirect === true}
                                senderUuid={sender?.uuid}
                                cardedRoomUrl={message.roomLink?.url}
                            />
                        {/if}
                    {:else if $content.loadFile}
                        <MessageFile {content} />
                    {:else if !hasLinkCard}
                        <svelte:component
                            this={messageType[contentType]}
                            on:updateMessageBody={updateMessageBody}
                            {content}
                            {...galleryProps}
                        />
                    {:else}
                        {#if shownBody !== ""}
                            {#key renewalText}
                                <svelte:component
                                    this={messageType[contentType]}
                                    on:updateMessageBody={updateMessageBody}
                                    content={renewalText
                                        ? readable({ ...$shownContent, body: `${shownBody} ${renewalText}.` })
                                        : shownContent}
                                />
                            {/key}
                        {/if}
                        <LinkPreview
                            body={previewBody}
                            mine={isMyMessage}
                            alone={shownBody === ""}
                            bare={bareRoomCard}
                            brick={message.brickDirect === true}
                            senderUuid={sender?.uuid}
                            cardedRoomUrl={message.roomLink?.url}
                            linkHidden={shownBody !== $content?.body?.trim()}
                        />
                    {/if}
                    {#if cardsAvailable}
                        <button class="show-as-text" type="button" on:click={() => (showAsText = !showAsText)}>
                            {showAsText ? $LL.chat.replyCards.showCards() : $LL.chat.replyCards.showText()}
                        </button>
                    {/if}
                    {#if $content?.forwarded && !isQuotedMessage && replyDepth === 0}
                        <MessageForwarded forwarded={$content.forwarded} part="body" />
                    {/if}
                    {#if message.tellCard && !$isDeleted}
                        <BrickTellCard card={message.tellCard} />
                    {/if}
                    {#if message.check && checkSender && sender?.chatId === checkSender && !isMyMessage && !isQuotedMessage && replyDepth === 0 && !plain && !$isDeleted && !$isModified && !$content.forwarded}
                        <CheckMessageItems check={message.check} eventId={id} />
                    {/if}
                    {#if message.voiceReply && !$isDeleted}
                        <SpokenReplyControl reply={message.voiceReply} />
                    {/if}
                    {#if message.brickWork && !$isDeleted && !isQuotedMessage && replyDepth === 0}
                        {#if message.brickWork.at === "start"}
                            <BrickWorkCard workId={message.brickWork.id} />
                        {:else}
                            <BrickWorkedWith workId={message.brickWork.id} />
                        {/if}
                    {/if}
                {:else if $content.body.trim() !== ""}
                    <div class="opacity-70">
                        <svelte:component this={messageType[contentType]} {content} />
                    </div>
                {/if}
                {#if notSent}
                    {#if $content.fileNames && $content.fileNames.length > 0}
                        <ul class="m-0 flex list-none flex-col gap-1 px-2 pt-1.5 opacity-70">
                            {#each $content.fileNames as fileName, index (index)}
                                <li class="flex min-w-0 items-center gap-1 text-xs">
                                    <IconPaperclip font-size="12" class="shrink-0" />
                                    <span class="truncate">{fileName}</span>
                                </li>
                            {/each}
                        </ul>
                    {/if}
                    <p
                        class="m-0 flex items-center gap-1.5 px-2 pb-1.5 pt-1 text-xs text-white/70"
                        data-testid="messageNotSent"
                    >
                        <IconInfoCircle font-size="14" class="shrink-0" />
                        {$LL.chat.thread.notSent()}
                    </p>
                {/if}

                {#if unsent && showNotSentLine}
                    <p
                        class="m-0 flex items-start gap-1.5 px-2 pb-1.5 pt-1.5 text-xs leading-5 text-white/85"
                        data-testid="messageSendFailed"
                        role="status"
                    >
                        <IconAlertTriangle font-size="14" class="mt-[3px] shrink-0 text-danger-400" />
                        <span
                            >{$LL.chat.messageNotSent()}
                            <button
                                type="button"
                                class="send-failed-action m-0 ms-1 p-0 bg-transparent border-0 text-xs font-bold text-white underline underline-offset-2 cursor-pointer"
                                data-testid="messageSendRetry"
                                on:click={() => unsent?.retry()}>{$LL.chat.deleteRetry()}</button
                            >
                            <button
                                type="button"
                                class="send-failed-action m-0 ms-4 p-0 bg-transparent border-0 text-xs font-bold text-white underline underline-offset-2 cursor-pointer"
                                data-testid="messageSendDelete"
                                on:click={() => unsent?.discard()}>{$LL.chat.delete()}</button
                            ></span
                        >
                    </p>
                {/if}
                {#if deleteFailed}
                    <p
                        class="m-0 flex items-start gap-1.5 px-2 pb-1.5 pt-1.5 text-xs leading-5 text-white/85"
                        data-testid="messageDeleteFailed"
                        role="status"
                    >
                        <IconAlertTriangle font-size="14" class="mt-[3px] shrink-0 text-danger-400" />
                        <span
                            >{deleteFailed.total > 1
                                ? $LL.chat.deleteFailedFiles({ failed: deleteFailed.failed, total: deleteFailed.total })
                                : $LL.chat.deleteFailed()}
                            <button
                                type="button"
                                class="m-0 ms-1 p-0 bg-transparent border-0 text-xs font-bold text-white underline underline-offset-2 cursor-pointer"
                                data-testid="messageDeleteRetry"
                                on:click={() => message.remove()}>{$LL.chat.deleteRetry()}</button
                            ></span
                        >
                    </p>
                {/if}
                {#if $reactionsWithUsers.length > 0}
                    <MessageReactions classes={isMyMessage ? "right-2" : "left-2"} reactions={$reactionsWithUsers} />
                {/if}
                {#if $isModified && !isSteps && !isAnswers}
                    <div class="text-white/50 text-xxs p-0 m-0 px-2 pb-1 text-right">
                        ({$LL.chat.messageEdited()})
                    </div>
                {/if}
            {/if}
        </div>
        <!-- A Brick's room card stands on its own under its words -->
        {#if message.roomLink && !$isDeleted && !$isModified && !$content?.forwarded && !isQuotedMessage && replyDepth === 0 && !notSent && $selectedChatMessageToEdit?.id !== id}
            <div class="room-card-holder">
                <BotRoomCard link={message.roomLink} botName={sender?.username} />
            </div>
        {/if}
        {#if actionable && !menuOpen}
            <div
                bind:this={barRef}
                class="options {barPlacement}"
                class:mine={isMyMessage}
                data-testid="messageHoverBar"
            >
                <MessageOptions {message} {messageRef} {forwardInBar} bind:open={barOpen} />
            </div>
        {/if}
    </div>
    {#if menuOpen && bubbleRef}
        <MessageActionMenu {message} anchor={bubbleRef} onClose={() => (menuOpen = false)} />
    {/if}
</div>

<style>
    #message {
        display: flex;
        align-items: flex-start;
        position: relative;
    }

    /* Wide enough for the swipe and the menus, without ever making the timeline scroll sideways. */
    #message.top-level {
        overflow-x: clip;
    }

    #message.menu-open {
        z-index: 60;
    }

    /* A message that mentions this person: its row is lit for them alone (the chip inside it is gold). */
    #message.mentions-me {
        background: rgba(242, 182, 50, 0.1);
        border-radius: 12px;
    }

    /*
     * The hover bar goes beside the bubble, toward the middle of the chat, so it covers nothing. When the bubble is too
     * wide for that, it sits just above the bubble's inner end instead.
     */
    .options {
        position: absolute;
        grid-area: message;
        z-index: 50;
        opacity: 0;
        pointer-events: none;
        transition: opacity 120ms ease;
    }

    .options.side {
        top: -2px;
        left: calc(100% + 6px);
    }

    .options.side.mine {
        left: auto;
        right: calc(100% + 6px);
    }

    .options.above {
        top: -28px;
        right: 0;
    }

    .options.above.mine {
        right: auto;
        left: 0;
    }

    @media (hover: hover) {
        #message.top-level:hover .options,
        #message.top-level:has(:focus-visible) .options,
        #message.bar-open .options {
            opacity: 1;
            pointer-events: auto;
        }
    }

    /* Phones use press and hold instead. */
    @media (hover: none) {
        .options {
            display: none;
        }

        /* Holding a message opens our menu, not the phone's text selection or image menu ("Copy text" covers it). */
        #message.top-level > .message-grid,
        #message.top-level > .message-grid :global(*) {
            -webkit-user-select: none;
            user-select: none;
            -webkit-touch-callout: none;
        }

        /* Except the field you edit a message in: you type, select and move the cursor there. */
        #message.top-level > .message-grid :global([contenteditable="true"]),
        #message.top-level > .message-grid :global([contenteditable="true"] *) {
            -webkit-user-select: text;
            user-select: text;
            -webkit-touch-callout: default;
        }
    }

    .swipe-reply {
        position: absolute;
        left: -30px;
        top: 50%;
        width: 24px;
        height: 24px;
        border-radius: 9999px;
        display: grid;
        place-items: center;
        background: rgb(255 255 255 / 0.14);
        color: #fff;
        pointer-events: none;
    }

    /* Not at the chat server yet: faded until it is, then as every message. */
    .message.sending {
        opacity: 0.55;
    }

    /* Easier to hit with a finger than the words alone, and never the other one's. */
    .send-failed-action {
        position: relative;
    }

    .send-failed-action::after {
        content: "";
        position: absolute;
        inset: -10px -8px;
    }

    .message.lifted {
        transform: scale(1.02);
        box-shadow: 0 14px 30px rgb(0 0 0 / 0.55);
    }

    :global(li.quote-flash) {
        animation: quote-flash 1.6s ease-out;
    }

    @keyframes -global-quote-flash {
        0%,
        30% {
            background-color: rgb(167 139 250 / 0.22);
        }
        100% {
            background-color: transparent;
        }
    }

    .container-grid {
        overflow: visible;
        display: grid;
        grid-gap: 0;
        grid-template-areas: "avatar label" "avatar message" ". response";
    }

    /*
     * Their label (name and time) also spans a spare column, so a long name never widens the bubble's column: a short
     * message keeps a short bubble, and the hover bar, placed on that column, stays beside it. Mine shows the time only.
     */
    .container-grid:not(.grid-container-inverted) {
        grid-template-columns: auto auto 1fr;
        grid-template-areas: "avatar label label" "avatar message ." ". card card" ". response .";
    }

    /* Outside the bubble. The name is a little smaller than the text but heavier, so it reads as a label. */
    /* Turns one reply between its cards and its plain words (this device only). */
    .show-as-text {
        display: block;
        margin: 0 10px 6px;
        padding: 2px 0;
        background: none;
        border: 0;
        color: rgba(255, 255, 255, 0.65);
        font-size: 11px;
        text-decoration: underline;
        cursor: pointer;
    }
    .show-as-text:hover,
    .show-as-text:focus-visible {
        color: white;
    }
    .messageHeader {
        grid-area: label;
        display: flex;
        align-items: baseline;
        gap: 6px;
        min-width: 0;
        padding: 0 2px 3px;
        line-height: 18px;
        white-space: nowrap;
    }

    .messageHeader.mine {
        justify-content: flex-end;
    }

    .messageHeader-name {
        font-size: 13px;
        font-weight: 600;
        color: rgb(255 255 255 / 0.9);
        overflow: hidden;
        text-overflow: ellipsis;
        min-width: 0;
    }

    /* A long name gives way: the time always shows. */
    .messageHeader-time {
        font-size: 11px;
        color: rgb(255 255 255 / 0.5);
        flex-shrink: 0;
    }

    /* The mark of a line that was said out loud: quiet, right after the time. */
    .messageHeader-spoken {
        display: inline-flex;
        flex-shrink: 0;
        align-self: center;
        margin-inline-start: -2px;
        color: rgb(255 255 255 / 0.55);
    }

    /* A bot's steps line is as wide as its words */
    .message.steps-line {
        min-width: 0;
    }

    /*
     * Under the bubble, from its left edge. Spanning the spare column too keeps the card from widening the bubble's: a
     * short message keeps a short bubble.
     */
    .room-card-holder {
        grid-area: card;
        min-width: 0;
    }

    /* A bot's artifact card stands on its own, with no bubble behind it: its frame is its edge. */
    .artifact-card-holder {
        width: 318px;
        max-width: 100%;
    }

    .message {
        grid-area: message;
        min-width: 180px;
        overflow-wrap: anywhere;
        position: relative;
        transition: transform 160ms ease, box-shadow 160ms ease;
    }

    .sender-avatar {
        grid-area: avatar;
        display: flex;
        align-self: start;
    }

    /* Not overflow: hidden, which would let the column shrink below the face's width in a narrow chat. */
    .sender-avatar.run-continued {
        visibility: hidden;
        height: 0;
    }
</style>
