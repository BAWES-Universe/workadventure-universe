<script lang="ts">
    import { getContext, hasContext, onDestroy } from "svelte";
    import { get, readable, type Readable } from "svelte/store";
    import LL from "../../../i18n/i18n-svelte";
    import { analyticsClient } from "../../Administration/AnalyticsClient";
    import PlaceKindIcon from "../../Components/Icons/PlaceKindIcon.svelte";
    import WokaImage from "../../Components/Woka/WokaImage.svelte";
    import { connectionManager } from "../../Connection/ConnectionManager";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { gameSceneStore } from "../../Stores/GameSceneStore";
    import { isLiveStreamingStore } from "../../Stores/IsStreamingStore";
    import { inBbbStore, inJitsiStore } from "../../Stores/MediaStore";
    import { videoStreamElementsStore } from "../../Stores/PeerStore";
    import { DIRECT_PARTNER_CONTEXT, type DirectPartner } from "../Components/Room/DirectChat/DirectPartnerStore";
    import {
        hereLine,
        othersInOrder,
        pointsAtSpot,
        presenceIn,
        sameRoom,
        type RoomCardAnswer,
        type RoomLink,
        type RoomPresence,
    } from "./RoomCard";
    import { lowerChatForVisit } from "./lowerChatForVisit";
    import { ANSWER_KEPT_MS, roomCardAccountStore, roomCardAnswer, roomLiveViewStore } from "./roomCardData";
    import { roomMapPicture } from "./roomMapPicture";
    import { IconLock } from "@wa-icons";

    /**
     * A room link sent in chat, shown as the room: its picture, who is there now and Visit, which moves you there in
     * this tab with the chat still open.
     */
    export let link: RoomLink;
    /** The card is the whole message. */
    export let alone = false;
    /** Nothing is around it, not even a bubble. */
    export let bare = false;
    /** The message text above no longer shows the link, so the card shows it when it has nothing else to show. */
    export let linkHidden = false;

    const AVATARS = 4;

    const partner: Readable<DirectPartner | undefined> = hasContext(DIRECT_PARTNER_CONTEXT)
        ? getContext(DIRECT_PARTNER_CONTEXT)
        : readable(undefined);

    let answer: RoomCardAnswer | undefined;
    let answered = false;
    let asked: string | undefined;
    let pictureFailed = false;
    let confirming = false;
    let question = "";
    let presence: RoomPresence | undefined;
    let stopPresence: (() => void) | undefined;
    let followed: string | undefined;
    let again: ReturnType<typeof setInterval> | undefined;

    $: ask(link.path, $roomCardAccountStore);

    function ask(path: string, account: number) {
        const wanted = `${account} ${path}`;
        if (wanted === asked) return;
        asked = wanted;
        answer = undefined;
        answered = false;
        pictureFailed = false;
        confirming = false;
        presence = undefined;
        stopFollowing();
        read(path, wanted);
        // The room can close to the reader while its card is on screen: asked again once the answer is old
        again = setInterval(() => read(path, wanted), ANSWER_KEPT_MS + 1_000);
    }

    function read(path: string, wanted: string) {
        roomCardAnswer(path)
            .then((result) => {
                // No answer this time keeps what was already shown
                if (asked !== wanted || (!result && answer)) return;
                answer = result;
                answered = true;
                follow(result?.status === "open" ? result.roomId : undefined);
            })
            .catch((error) => {
                console.error(error);
                if (asked === wanted) answered = true;
            });
    }

    /** Follows who is in the room while it is one the reader may see. */
    function follow(roomId: string | undefined) {
        if (roomId === followed) return;
        stopPresence?.();
        stopPresence = undefined;
        presence = undefined;
        followed = roomId;
        if (!roomId) return;
        stopPresence = roomLiveViewStore.subscribe((view) => {
            presence = presenceIn(view, roomId);
        });
    }

    function stopFollowing() {
        clearInterval(again);
        follow(undefined);
    }

    onDestroy(() => {
        asked = undefined;
        stopFollowing();
    });

    $: inRoom = sameRoom($gameSceneStore?.roomUrl, link.url);
    // In the room already, a link to a spot in it still takes you to the spot
    $: here = inRoom && !pointsAtSpot(link.url);
    $: others = presence ? othersInOrder(presence.people, $partner?.uuid) : [];
    $: avatars = [...others, ...(presence?.people.filter((person) => person.you) ?? [])]
        .filter((person) => person.woka.length > 0)
        .slice(0, AVATARS);
    $: line = presence ? hereLine(presence, $partner?.uuid) : undefined;
    $: lineText = line ? hereText(line) : "";

    // Its picture: the one somebody made of the map, else one drawn here from the map itself, once the card is near the
    // screen. Until there is one, and where there can be none, the same place shows the brand's colours and a door.
    let near = false;
    let drawn: { from: string; picture: string } | undefined;
    $: made = answer?.status === "open" && !pictureFailed ? answer.pictureUrl : undefined;
    $: mapUrl = answer?.status === "open" ? answer.mapUrl : undefined;
    $: if (near && !made && mapUrl) draw(mapUrl);
    $: picture = made ?? (drawn && drawn.from === mapUrl ? drawn.picture : undefined);

    function draw(from: string) {
        roomMapPicture(from, get(gameSceneStore)?.room?.mapStorageUrl)
            .then((found) => {
                if (found && from === mapUrl) drawn = { from, picture: found };
            })
            .catch((error) => console.error(error));
    }

    function watch(node: HTMLElement) {
        if (typeof IntersectionObserver === "undefined") {
            near = true;
            return;
        }
        const observer = new IntersectionObserver(
            (entries) => {
                near = entries[entries.length - 1]?.isIntersecting ?? near;
            },
            { rootMargin: "200px" }
        );
        observer.observe(node);
        return { destroy: () => observer.disconnect() };
    }

    function hereText(line: NonNullable<ReturnType<typeof hereLine>>): string {
        const words = $LL.chat.roomCard;
        if (line.kind === "nobody") return words.nobody();
        if (line.kind === "none") return "";
        const [first = "", second = "", third = ""] = line.names;
        if (line.kind === "names") {
            if (line.names.length === 1) return words.oneHere({ first });
            if (line.names.length === 2) return words.twoHere({ first, second });
            return words.threeHere({ first, second, third });
        }
        if (line.names.length === 1) {
            return line.rest === 1 ? words.oneAndOneOther({ first }) : words.oneAndOthers({ first, count: line.rest });
        }
        return line.rest === 1
            ? words.twoAndOneOther({ first, second })
            : words.twoAndOthers({ first, second, count: line.rest });
    }

    /** What to ask before leaving, or undefined when nobody would be left behind. */
    function leaveQuestion(): string | undefined {
        const words = $LL.chat.roomCard;
        const names = get(videoStreamElementsStore)
            .filter((box) => !box.isMegaphoneSpace)
            .map((box) => box.spaceUser.name);
        if (names.length === 1) return words.leaveOne({ first: names[0] });
        if (names.length === 2) return words.leaveTwo({ first: names[0], second: names[1] });
        if (names.length > 2) return words.leaveOthers({ first: names[0], count: names.length - 1 });
        if (get(isLiveStreamingStore) || get(inJitsiStore) || get(inBbbStore)) return words.leave();
        return undefined;
    }

    function visit() {
        const asks = leaveQuestion();
        if (asks) {
            question = asks;
            confirming = true;
            return;
        }
        go();
    }

    function go() {
        confirming = false;
        lowerChatForVisit();
        const scene = gameManager.getCurrentGameScene();
        // In the same room, going there only reaches an entry point: a place or a person is walked to
        if (inRoom && scene.goToSpotInRoom(link.url)) return;
        scene.goToRoom(link.url);
    }

    function signIn() {
        analyticsClient.login();
        connectionManager.goToSignIn();
    }
</script>

{#if !answered}
    <div
        class="room-card"
        class:room-card-alone={alone}
        class:room-card-bare={bare}
        data-testid="roomCardLoading"
        aria-busy="true"
    >
        <div class="room-card-scene room-card-waiting" />
        <div class="room-card-bar w-1/2" />
        <div class="room-card-bar w-1/3" />
        <div class="room-card-pill" />
    </div>
{:else if answer?.status === "open"}
    <div class="room-card" class:room-card-alone={alone} class:room-card-bare={bare} data-testid="roomCard" use:watch>
        <!-- One box of one size whoever is in the room, so the card never changes shape -->
        <div class="room-card-scene" class:room-card-peopled={avatars.length > 0} data-testid="roomCardScene">
            {#if picture}
                <img
                    class="room-card-picture"
                    src={picture}
                    alt=""
                    draggable="false"
                    referrerpolicy="no-referrer"
                    data-testid="roomCardPicture"
                    on:error={() => (pictureFailed = true)}
                />
            {:else}
                <span class="room-card-door" data-testid="roomCardDoor">
                    <PlaceKindIcon kind="room" size={avatars.length > 0 ? 38 : 46} />
                </span>
            {/if}
            {#if presence && presence.count > 0}
                <span class="room-card-count" data-testid="roomCardCount">
                    <span class="room-card-dot" />{$LL.chat.roomCard.hereNow({ count: presence.count })}
                </span>
            {/if}
            {#if avatars.length > 0}
                <div class="room-card-avatars" aria-hidden="true">
                    {#each avatars as person (person.uuid)}
                        <span class="room-card-avatar">
                            <WokaImage layers={person.woka} selectedTextures={{}} canvasSize={64} />
                        </span>
                    {/each}
                </div>
            {/if}
        </div>
        <div class="room-card-room">
            <PlaceKindIcon kind="room" size={20} />
            <span class="room-card-name" dir="auto">{answer.room}</span>
        </div>
        {#if answer.world || answer.universe}
            <div class="room-card-where">
                {#if answer.world}
                    <span class="room-card-place">
                        <PlaceKindIcon kind="world" size={14} />
                        <span dir="auto">{answer.world}</span>
                    </span>
                {/if}
                {#if answer.universe}
                    <span class="room-card-place">
                        <PlaceKindIcon kind="universe" size={15} />
                        <span dir="auto">{answer.universe}</span>
                    </span>
                {/if}
            </div>
        {/if}
        {#if lineText}
            <div class="room-card-here-line" data-testid="roomCardPeople">{lineText}</div>
        {/if}
        {#if here}
            <span class="room-card-you" data-testid="roomCardHere">{$LL.chat.botStatus.inThisRoom()}</span>
        {:else if confirming}
            <div class="room-card-question" role="alert">{question}</div>
            <div class="room-card-choice">
                <button
                    type="button"
                    class="u-cta-secondary room-card-button"
                    on:click={() => (confirming = false)}
                    data-testid="roomCardStay"
                >
                    {$LL.chat.roomCard.stay()}
                </button>
                <button type="button" class="u-cta room-card-button" on:click={go} data-testid="roomCardLeave">
                    {$LL.chat.botStatus.visit()}
                </button>
            </div>
        {:else}
            <button
                type="button"
                class="u-cta room-card-button"
                aria-label={$LL.chat.roomCard.visitAria({ room: answer.room })}
                on:click={visit}
                data-testid="roomCardVisit"
            >
                {$LL.chat.botStatus.visit()}
            </button>
        {/if}
    </div>
{:else if answer}
    <div class="room-card" class:room-card-alone={alone} class:room-card-bare={bare} data-testid="roomCardClosed">
        <div class="room-card-closed">
            <IconLock font-size="18" class="flex-none mt-0.5" />
            <div class="min-w-0">
                <div class="room-card-closed-title">
                    {answer.status === "sign_in" ? $LL.chat.roomCard.signInTitle() : $LL.chat.roomCard.lockedTitle()}
                </div>
                {#if answer.status === "unavailable"}
                    <div class="room-card-closed-body">{$LL.chat.roomCard.lockedBody()}</div>
                {/if}
            </div>
        </div>
        {#if answer.status === "sign_in"}
            <button type="button" class="u-cta room-card-button" on:click={signIn} data-testid="roomCardSignIn">
                {$LL.chat.roomCard.signIn()}
            </button>
        {/if}
    </div>
{:else if linkHidden}
    <!-- Orbit didn't answer: the link itself, which opens in this window. -->
    <div class="room-card" class:room-card-alone={alone} class:room-card-bare={bare}>
        <button type="button" class="room-card-fallback" on:click={visit} data-testid="roomCardFallback" dir="ltr">
            {link.url}
        </button>
        {#if confirming}
            <div class="room-card-question" role="alert">{question}</div>
            <div class="room-card-choice">
                <button type="button" class="u-cta-secondary room-card-button" on:click={() => (confirming = false)}>
                    {$LL.chat.roomCard.stay()}
                </button>
                <button type="button" class="u-cta room-card-button" on:click={go}>
                    {$LL.chat.botStatus.visit()}
                </button>
            </div>
        {/if}
    </div>
{/if}

<style lang="scss">
    /* The same card in a blue bubble, in a dark one and on its own: its own dark ground and edge, never see-through. */
    .room-card {
        box-sizing: border-box;
        width: 300px;
        max-width: calc(100% - 16px);
        margin: 2px 8px 8px;
        padding: 9px;
        border-radius: 18px;
        background: #0e0c18;
        border: 1px solid rgba(167, 139, 250, 0.28);
        color: white;
        text-align: start;
    }
    .room-card-alone {
        margin-top: 8px;
    }
    .room-card-bare {
        max-width: 100%;
        margin: 0;
    }
    .room-card-scene {
        position: relative;
        height: 128px;
        border-radius: 11px;
        overflow: hidden;
        background: linear-gradient(135deg, rgba(139, 44, 245, 0.6), rgba(61, 90, 245, 0.5));
    }
    .room-card-waiting {
        background: rgba(255, 255, 255, 0.08);
    }
    .room-card-bar,
    .room-card-pill {
        height: 14px;
        margin: 12px 4px 0;
        border-radius: 9999px;
        background: rgba(255, 255, 255, 0.08);
    }
    .room-card-pill {
        height: 40px;
        margin-inline: 0;
    }
    .room-card-picture {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
    }
    .room-card-door {
        display: flex;
        align-items: center;
        justify-content: center;
        height: 100%;
    }
    /* The avatars stand along the bottom: the door moves up, clear of their heads. */
    .room-card-peopled .room-card-door {
        height: 62px;
        padding-top: 6px;
        box-sizing: border-box;
    }
    .room-card-count {
        position: absolute;
        top: 8px;
        inset-inline-start: 8px;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border-radius: 9999px;
        background: rgba(20, 18, 31, 0.85);
        font-size: 11.5px;
        font-weight: 700;
        line-height: 1.3;
    }
    .room-card-dot {
        width: 7px;
        height: 7px;
        border-radius: 9999px;
        background: #4ade80;
    }
    .room-card-avatars {
        position: absolute;
        inset-inline: 0;
        bottom: 2px;
        display: flex;
        justify-content: center;
        gap: 6px;
    }
    .room-card-avatar {
        display: block;
        width: 64px;
        height: 64px;
        flex: 0 1 64px;
        min-width: 0;
        filter: drop-shadow(0 3px 3px rgba(0, 0, 0, 0.55));
    }
    .room-card-room {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        margin: 12px 4px 0;
    }
    .room-card-room :global(svg) {
        margin-top: 2px;
    }
    .room-card-name {
        min-width: 0;
        font-size: 19px;
        font-weight: 700;
        line-height: 1.25;
        overflow-wrap: anywhere;
    }
    .room-card-where {
        display: flex;
        flex-wrap: wrap;
        gap: 3px 14px;
        margin: 6px 4px 0;
        font-size: 13px;
        line-height: 1.35;
        color: rgba(255, 255, 255, 0.72);
    }
    .room-card-place {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        max-width: 100%;
        overflow-wrap: anywhere;
    }
    .room-card-here-line {
        margin: 7px 4px 0;
        font-size: 13px;
        line-height: 1.35;
        color: rgba(255, 255, 255, 0.72);
        overflow-wrap: anywhere;
    }
    .room-card-question {
        margin: 10px 4px 0;
        font-size: 13px;
        font-weight: 700;
        line-height: 1.35;
        overflow-wrap: anywhere;
    }
    .room-card-choice {
        display: flex;
        gap: 8px;
    }
    .room-card-button,
    .room-card-you {
        display: flex;
        flex: 1;
        align-items: center;
        justify-content: center;
        width: 100%;
        min-height: 40px;
        margin: 12px 0 0;
        padding: 0 14px;
        border-radius: 9999px;
        box-sizing: border-box;
        font-size: 14px;
        font-weight: 700;
        line-height: 1;
        color: white;
    }
    .room-card-button {
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
    }
    .room-card-you {
        background: rgba(255, 255, 255, 0.08);
        color: rgba(255, 255, 255, 0.8);
    }
    .room-card-closed {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        margin: 3px 4px;
    }
    .room-card-closed-title {
        font-size: 15px;
        font-weight: 700;
        line-height: 1.25;
    }
    .room-card-closed-body {
        margin-top: 2px;
        font-size: 13px;
        line-height: 1.35;
        color: rgba(255, 255, 255, 0.72);
    }
    .room-card-fallback {
        display: block;
        margin: 0;
        padding: 3px 4px;
        border: 0;
        background: transparent;
        color: inherit;
        font-size: 13px;
        text-align: start;
        text-decoration: underline;
        overflow-wrap: anywhere;
        cursor: pointer;
    }
    /* On a touch screen the card is a little wider and each button a full tap target. */
    @media (pointer: coarse) {
        .room-card {
            width: 322px;
        }
        .room-card-scene {
            height: 138px;
        }
        .room-card-peopled .room-card-door {
            height: 72px;
        }
        .room-card-name {
            font-size: 20px;
        }
        .room-card-button,
        .room-card-you {
            min-height: 46px;
            font-size: 15px;
        }
        .room-card-pill {
            height: 46px;
        }
    }
</style>
