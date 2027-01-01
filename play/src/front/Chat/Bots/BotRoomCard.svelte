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
    import { peopleInRoom, type UsersByRoom } from "./roomPeople";
    import RoomPicture from "./RoomPicture.svelte";
    import { partnerInRoom, roomCardTarget, visitBotRoom } from "./visitBotRoom";
    import { IconLock } from "@wa-icons";

    /** The room a bot's reply names, with where it is and a Visit button that takes you to the bot there. */
    export let link: BotRoomLink;
    export let botName: string | undefined;

    const partner: Readable<DirectPartner | undefined> = hasContext(DIRECT_PARTNER_CONTEXT)
        ? getContext(DIRECT_PARTNER_CONTEXT)
        : readable(undefined);

    $: currentRoomUrl = $gameSceneStore?.roomUrl;
    $: inCardsRoom = partnerInRoom($partner, link.url);
    $: here = roomCardTarget(link, inCardsRoom, currentRoomUrl) === "here";

    // Who is in the room now, as this game already knows it: the people of this world, bots left out. A room of another world, or an empty one,
    // says nothing rather than a number that may be wrong.
    let usersByRoom: Readable<UsersByRoom> = readable(new Map());
    function watchPeople(scene: typeof $gameSceneStore) {
        usersByRoom = readable(new Map());
        scene?.userProviderMerger
            ?.then((merger) => {
                if (scene === $gameSceneStore) usersByRoom = merger.usersByRoomStore;
            })
            .catch((error) => console.warn("Could not read who is in the room", error));
    }
    $: watchPeople($gameSceneStore);

    // Whether the reader may open the room, as Orbit says now: a card stays in the chat long after they could. Until it says
    // they may, the card counts nobody.
    let access: RoomCardAnswer["status"] | undefined;
    let asked: string | undefined;
    let again: ReturnType<typeof setInterval> | undefined;
    let going = false;
    let latest = 0;
    $: people = access === "open" && !link.later ? peopleInRoom($usersByRoom, link.url) : 0;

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

    function updateAccess(request: number, wanted: string | undefined, answer: RoomCardAnswer | undefined) {
        if (asked === wanted && latest === request) access = answer?.status;
    }

    function read(wantedPath: string, wanted: string) {
        const request = ++latest;
        roomCardAnswer(wantedPath)
            .then((answer) => updateAccess(request, wanted, answer))
            .catch(() => updateAccess(request, wanted, undefined));
    }

    async function visit() {
        if (going || access !== "open" || !path) return;
        const wanted = asked;
        const url = link.url;
        const request = ++latest;
        going = true;
        try {
            // Asked again at the tap. With no answer the tap goes on: the room itself refuses who may not enter
            const answer = path
                ? await roomCardAnswer(path, { fresh: true }).catch((error) => {
                      console.error(error);
                      return undefined;
                  })
                : undefined;
            // A stale answer cannot open another account's or another message's room.
            if (request !== latest || wanted !== asked || url !== link.url) return;
            if (answer && answer.status !== "open") {
                updateAccess(request, wanted, answer);
                return;
            }
            visitBotRoom(link, inCardsRoom, currentRoomUrl);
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
{:else if access !== "open"}
    <div class="bot-room-card" data-testid="botRoomCard" aria-busy="true">
        <span class="bot-room-card-muted">{$LL.chat.loading()}</span>
    </div>
{:else}
    <div class="bot-room-card" data-testid="botRoomCard">
        <RoomPicture reference={link.picture} />
        <div class="bot-room-card-room">
            <PlaceKindIcon kind="room" size={20} />
            <span class="bot-room-card-name" dir="auto">{link.room}</span>
        </div>
        {#if link.world || link.universe}
            <div class="bot-room-card-where">
                {#if link.world}
                    <span class="bot-room-card-place">
                        <PlaceKindIcon kind="world" size={14} />
                        <span dir="auto">{link.world}</span>
                    </span>
                {/if}
                {#if link.universe}
                    <span class="bot-room-card-place">
                        <PlaceKindIcon kind="universe" size={15} />
                        <span dir="auto">{link.universe}</span>
                    </span>
                {/if}
            </div>
        {/if}
        <!-- Only when it is about now: not for a room they will go to later -->
        {#if access === "open" && people > 0 && !here && !link.later}
            <div class="bot-room-card-people" data-testid="botRoomCardPeople">
                {$LL.chat.botStatus.peopleInRoom({ count: people })}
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
    /* It stands on its own under the Brick's words, not inside their bubble: its frame is its edge. */
    .bot-room-card {
        box-sizing: border-box;
        width: 300px;
        max-width: 100%;
        margin: 4px 0;
        padding: 9px;
        border-radius: 18px;
        background: #0e0c18;
        border: 1px solid rgba(167, 139, 250, 0.28);
        color: white;
        text-align: start;
    }
    .bot-room-card-room {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        margin: 12px 4px 0;
    }
    .bot-room-card-room :global(svg) {
        margin-top: 2px;
    }
    .bot-room-card-name {
        min-width: 0;
        font-size: 19px;
        font-weight: 700;
        line-height: 1.25;
        overflow-wrap: anywhere;
    }
    .bot-room-card-where {
        display: flex;
        flex-wrap: wrap;
        gap: 3px 14px;
        margin: 6px 4px 0;
        font-size: 13px;
        line-height: 1.35;
        color: rgba(255, 255, 255, 0.72);
    }
    .bot-room-card-place {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        max-width: 100%;
        overflow-wrap: anywhere;
    }
    .bot-room-card-people {
        margin: 7px 4px 0;
        font-size: 13px;
        line-height: 1.35;
        color: rgba(255, 255, 255, 0.72);
    }
    .bot-room-card-muted {
        margin: 0 4px;
        font-size: 13px;
        line-height: 1.35;
        color: rgba(255, 255, 255, 0.72);
    }
    .bot-room-card-closed {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        margin: 3px 4px 0;
    }
    .bot-room-card-closed .bot-room-card-name {
        font-size: 15px;
    }
    .bot-room-card-closed .bot-room-card-muted {
        margin: 2px 0 0;
    }
    .bot-room-card-actions {
        display: flex;
        align-items: center;
        margin-top: 12px;
    }
    .bot-room-card-actions:empty {
        margin: 0;
    }
    .bot-room-card-button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        height: 40px;
        margin: 0;
        padding: 0 14px;
        border-radius: 9999px;
        font-size: 14px;
        font-weight: 700;
        line-height: 1;
        white-space: nowrap;
        color: white;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
    }
    /* On a touch screen the card is a little wider and the button a full tap target. */
    @media (pointer: coarse) {
        .bot-room-card {
            width: 322px;
        }
        .bot-room-card-name {
            font-size: 20px;
        }
        .bot-room-card-button {
            height: 46px;
            font-size: 15px;
        }
    }
</style>
