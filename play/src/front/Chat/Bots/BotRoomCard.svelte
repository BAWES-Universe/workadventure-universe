<script lang="ts">
    import { getContext, hasContext, onDestroy } from "svelte";
    import { readable, type Readable } from "svelte/store";
    import { LL } from "../../../i18n/i18n-svelte";
    import { analyticsClient } from "../../Administration/AnalyticsClient";
    import { connectionManager } from "../../Connection/ConnectionManager";
    import { gameSceneStore } from "../../Stores/GameSceneStore";
    import PlaceKindIcon from "../../Components/Icons/PlaceKindIcon.svelte";
    import { DIRECT_PARTNER_CONTEXT, type DirectPartner } from "../Components/Room/DirectChat/DirectPartnerStore";
    import { readRoomLink, type RoomCardAnswer } from "../LinkPreview/RoomCard";
    import { ANSWER_KEPT_MS, roomCardAccountStore, roomCardAnswer } from "../LinkPreview/roomCardData";
    import type { BotRoomLink } from "./BotRoomLink";
    import { peopleInRoom, quietIn, type UsersByRoom } from "./roomPeople";
    import RoomPicture from "./RoomPicture.svelte";
    import { roomCardTarget, visitBotRoom } from "./visitBotRoom";
    import { IconLock } from "@wa-icons";

    /** The room a bot's reply names, with where it is and a Visit button that takes you to the bot there. */
    export let link: BotRoomLink;
    export let botName: string | undefined;

    const partner: Readable<DirectPartner | undefined> = hasContext(DIRECT_PARTNER_CONTEXT)
        ? getContext(DIRECT_PARTNER_CONTEXT)
        : readable(undefined);

    $: currentRoomUrl = $gameSceneStore?.roomUrl;
    $: here = roomCardTarget(link, $partner, currentRoomUrl) === "here";

    // Who is in the room now, as this game already knows it: the people of this world, bots left out. A room of another world, or an empty one,
    // says nothing rather than a number that may be wrong.
    let usersByRoom: Readable<UsersByRoom> = readable(new Map());
    function watchPeople(scene: typeof $gameSceneStore) {
        scene?.userProviderMerger
            ?.then((merger) => {
                usersByRoom = merger.usersByRoomStore;
            })
            .catch((error) => console.warn("Could not read who is in the room", error));
    }
    $: watchPeople($gameSceneStore);
    $: people = peopleInRoom($usersByRoom, link.url);
    $: quiet = quietIn($usersByRoom, link.url);

    // Whether the reader may open the room, as Orbit says now: a card stays in the chat long after they could. Until it says
    // they may, the card counts nobody.
    let access: RoomCardAnswer["status"] | undefined;
    let asked: string | undefined;
    let again: ReturnType<typeof setInterval> | undefined;
    let going = false;

    $: path = readRoomLink(link.url, new URL(link.url).origin)?.path;
    $: ask(path, $roomCardAccountStore);
    $: closed = access === "unavailable" || access === "sign_in";

    function ask(wantedPath: string | undefined, account: number) {
        const wanted = `${account} ${wantedPath}`;
        if (wanted === asked) return;
        asked = wanted;
        access = undefined;
        clearInterval(again);
        if (!wantedPath) return;
        read(wantedPath, wanted);
        again = setInterval(() => read(wantedPath, wanted), ANSWER_KEPT_MS + 1_000);
    }

    function read(wantedPath: string, wanted: string) {
        roomCardAnswer(wantedPath)
            .then((answer) => {
                // No answer this time keeps what was known
                if (asked === wanted && answer) access = answer.status;
            })
            .catch((error) => console.error(error));
    }

    async function visit() {
        if (going) return;
        going = true;
        try {
            // Asked again at the tap. With no answer the tap goes on: the room itself refuses who may not enter
            const answer = path
                ? await roomCardAnswer(path, { fresh: true }).catch((error) => {
                      console.error(error);
                      return undefined;
                  })
                : undefined;
            if (answer && answer.status !== "open") {
                access = answer.status;
                return;
            }
            visitBotRoom(link, $partner, currentRoomUrl);
        } finally {
            // Only this tap set it: a second one returns at the first line while it is set
            // eslint-disable-next-line require-atomic-updates
            going = false;
        }
    }

    function signIn() {
        analyticsClient.login();
        connectionManager.goToSignIn();
    }

    onDestroy(() => {
        asked = undefined;
        clearInterval(again);
    });
</script>

{#if closed}
    <div class="bot-room-card" data-testid="botRoomCardClosed">
        <div class="bot-room-card-closed">
            <IconLock font-size="18" class="flex-none mt-0.5" />
            <div class="min-w-0">
                <div class="bot-room-card-name">
                    {access === "sign_in" ? $LL.chat.roomCard.signInTitle() : $LL.chat.roomCard.lockedTitle()}
                </div>
                {#if access === "unavailable"}
                    <div class="bot-room-card-muted">{$LL.chat.roomCard.lockedBody()}</div>
                {/if}
            </div>
        </div>
        <div class="bot-room-card-actions">
            {#if access === "sign_in"}
                <button type="button" class="u-cta bot-room-card-button" on:click={signIn}>
                    {$LL.chat.roomCard.signIn()}
                </button>
            {/if}
        </div>
    </div>
{:else}
    <div class="bot-room-card" data-testid="botRoomCard">
        {#if link.title}
            <div class="bot-room-card-muted bot-room-card-title" dir="auto" data-testid="botRoomCardTitle">
                {link.title}
            </div>
        {/if}
        <RoomPicture reference={link.picture} name={link.room} />
        <!-- One line that wraps: the room, then its world and universe, each behind its own icon -->
        <div class="bot-room-card-line">
            <span class="bot-room-card-place">
                <PlaceKindIcon kind="room" size={16} />
                <span class="bot-room-card-name" dir="auto">{link.room}</span>
            </span>
            {#if link.world}
                <span class="bot-room-card-place">
                    <PlaceKindIcon kind="world" size={14} />
                    <span class="bot-room-card-name" dir="auto">{link.world}</span>
                </span>
            {/if}
            {#if link.universe}
                <span class="bot-room-card-place">
                    <PlaceKindIcon kind="universe" size={14} />
                    <span class="bot-room-card-name" dir="auto">{link.universe}</span>
                </span>
            {/if}
        </div>
        {#if access === "open" && people > 0 && !here}
            <div class="bot-room-card-muted bot-room-card-people" data-testid="botRoomCardPeople">
                {$LL.chat.botStatus.peopleInRoom({ count: people })}
                {#if $quiet}<span data-testid="botRoomCardQuiet">· {$LL.chat.botStatus.quietRoom()}</span>{/if}
            </div>
        {/if}
        <div class="bot-room-card-actions">
            {#if here}
                <span class="bot-room-card-muted" data-testid="botRoomCardHere">{$LL.chat.botStatus.inThisRoom()}</span>
            {:else}
                <button
                    type="button"
                    class="u-cta bot-room-card-button"
                    aria-label={$LL.chat.botStatus.visitAria({ name: botName ?? "", room: link.room })}
                    aria-busy={going}
                    on:click={visit}
                    data-testid="botRoomCardVisit"
                >
                    {$LL.chat.botStatus.visit()}
                </button>
            {/if}
        </div>
    </div>
{/if}

<style lang="scss">
    /* The same card as a link's preview, so it reads as part of the message; its button is the chat's pill. */
    .bot-room-card {
        box-sizing: border-box;
        width: 300px;
        max-width: calc(100% - 16px);
        margin: 2px 8px 8px;
        padding: 9px 10px 0;
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.1);
        color: white;
    }
    .bot-room-card-title {
        margin-bottom: 7px;
        overflow-wrap: anywhere;
    }
    .bot-room-card-line {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px 10px;
        min-width: 0;
    }
    .bot-room-card-place {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
        max-width: 100%;
    }
    .bot-room-card-name {
        min-width: 0;
        font-size: 13.5px;
        font-weight: 700;
        line-height: 1.3;
        overflow-wrap: anywhere;
    }
    .bot-room-card-muted {
        font-size: 12px;
        line-height: 1.35;
        color: rgba(255, 255, 255, 0.65);
    }
    .bot-room-card-people {
        margin-top: 4px;
    }
    .bot-room-card-closed {
        display: flex;
        align-items: flex-start;
        gap: 10px;
    }
    .bot-room-card-actions {
        display: flex;
        align-items: center;
        min-height: 32px;
        padding: 8px 0 10px;
    }
    .bot-room-card-button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        height: 38px;
        margin: 0;
        padding: 0 14px;
        border-radius: 9999px;
        font-size: 12px;
        font-weight: 700;
        line-height: 1;
        white-space: nowrap;
        color: white;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
    }
    /* On a touch screen the button is a full 44px tap target, as on a link's card. */
    @media (pointer: coarse) {
        .bot-room-card-button {
            height: 44px;
            padding: 0 18px;
            font-size: 13px;
        }
    }
</style>
