<script lang="ts">
    import { getContext, hasContext } from "svelte";
    import { readable } from "svelte/store";
    import type { Readable } from "svelte/store";
    import LL from "../../../../../i18n/i18n-svelte";
    import type { ProximityChatRoom } from "../../../Connection/Proximity/ProximityChatRoom";
    import TopRowAvatar from "../../TopRow/TopRowAvatar.svelte";
    import { formatPeopleNames, resolveTopRowState } from "../../TopRow/TopRowSummary";
    import RaisedHandsPill from "../../../../Components/Video/RaisedHandsPill.svelte";
    import { chatSheetLayoutStore } from "../../../ChatSheetStore";
    import { openRoomDetailsIdStore } from "../../../Stores/ChatDetailsStore";
    import { PERSON_COLOUR_CONTEXT, type PersonColourOf } from "../../../Stores/ChatUserWokaStore";
    import { myBricksStore } from "../../../Bricks/MyBricksStore";
    import { nearbyTitleLines } from "./nearbyTitle";
    import { IconMessageCircle2 } from "@wa-icons";

    /**
     * Header title of the proximity chat: labelled as such, with the wokas and names of who you're with on a live
     * line while the bubble lasts. People come and go in one timeline, so the line names who a message sent now goes to.
     */
    export let room: ProximityChatRoom;

    const MAX_STACKED_AVATARS = 3;

    const participants = room.participants;
    const spaceKind = room.spaceKind;
    const spaceName = room.name;

    // Each woka sits on the person's colour from People, as in the chat list.
    const colourOf: Readable<PersonColourOf> = hasContext(PERSON_COLOUR_CONTEXT)
        ? getContext(PERSON_COLOUR_CONTEXT)
        : readable(() => undefined);

    // Only what the proximity chat itself is connected to: that is where a message sent now goes.
    $: state = resolveTopRowState({
        spaceKind: $spaceKind,
        spaceName: $spaceName,
        participants: $participants,
        areas: [],
    });
    $: people = state.kind === "withPeople" ? state.people : [];
    $: stackedPeople = people.slice(0, MAX_STACKED_AVATARS);
    $: names = formatPeopleNames(
        people.map((person) => person.name),
        { two: $LL.chat.topRow.twoNames, more: $LL.chat.topRow.moreNames }
    );
    // The title always says what this chat is; who is in it right now goes on the line underneath.
    $: ({ title, subtitle, isLive } = nearbyTitleLines(
        state,
        names,
        $LL,
        ($myBricksStore ?? []).map((brick) => brick.id)
    ));
</script>

<div class="flex min-w-0 max-w-full items-center justify-start gap-2.5" data-testid="threadNow" data-state={state.kind}>
    <!-- The name opens the chat's details: who is here and what was shared. -->
    <button
        type="button"
        class="thread-title flex min-w-0 items-center gap-2.5 px-2"
        aria-label={$LL.chat.details.open({ name: title })}
        data-testid="nearbyTitleButton"
        on:click={() => openRoomDetailsIdStore.set(room.id)}
    >
        <div class="relative flex shrink-0 items-center" aria-hidden="true">
            {#if stackedPeople.length > 0}
                {#each stackedPeople as person, index (person.id)}
                    <span class={index === 0 ? "" : "-ms-3"} style:z-index={MAX_STACKED_AVATARS - index}>
                        <TopRowAvatar
                            pictureStore={person.pictureStore}
                            name={person.name}
                            color={$colourOf(person.chatId, person.name)}
                        />
                    </span>
                {/each}
                {#if isLive}
                    <span
                        class="thread-live-ring absolute -inset-1 rounded-full border-2 border-solid border-success"
                    />
                {/if}
            {:else}
                <span class="flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white/70">
                    <IconMessageCircle2 font-size="16" />
                </span>
            {/if}
        </div>
        <div class="flex min-w-0 flex-col items-start">
            <div class="max-w-full truncate text-md font-bold leading-5" data-testid="roomName">{title}</div>
            <div class="flex max-w-full items-center gap-1.5 text-xs text-white/60" data-testid="threadNowLabel">
                {#if isLive}
                    <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-success" aria-hidden="true" />
                {/if}
                <span class="truncate">{subtitle}</span>
            </div>
        </div>
    </button>
    {#if $chatSheetLayoutStore && isLive}
        <!-- With the phone's chat sheet open, the "N raised" pill under the videos moves up here. -->
        <RaisedHandsPill compact />
    {/if}
</div>

<style>
    .thread-title {
        margin: 0;
        padding-block: 0.25rem;
        border-radius: 0.75rem;
        color: inherit;
        font: inherit;
        text-align: start;
        background: transparent;
    }
    .thread-title:hover {
        background: rgba(255, 255, 255, 0.08);
    }
    .thread-title:focus-visible {
        outline: 2px solid rgba(196, 181, 253, 0.9);
        outline-offset: -2px;
    }
    .thread-live-ring {
        opacity: 0.5;
    }

    @media (prefers-reduced-motion: no-preference) {
        .thread-live-ring {
            animation: thread-live-ring 2.2s ease-out infinite;
        }
    }

    @keyframes thread-live-ring {
        0% {
            transform: scale(0.94);
            opacity: 0.6;
        }
        100% {
            transform: scale(1.18);
            opacity: 0;
        }
    }
</style>
