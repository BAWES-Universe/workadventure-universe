<script lang="ts">
    import { onDestroy } from "svelte";
    import { GuideTripReason } from "@workadventure/messages";
    import { FOLLOW_REQUEST_TIMEOUT_MS } from "@workadventure/shared-utils";
    import type { FollowAnswer, FollowNote } from "../../Stores/FollowStore";
    import {
        acceptFollowRequest,
        closeGuide,
        endFollow,
        endGuide,
        followAskedStore,
        followNameOf,
        followNoteStore,
        followRequestStartedAtStore,
        followRoleStore,
        followStateStore,
        followUsersStore,
        guideTripStore,
    } from "../../Stores/FollowStore";
    import LL from "../../../i18n/i18n-svelte";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import FollowWoka from "./FollowWoka.svelte";
    import { IconX } from "@wa-icons";

    function name(userId: number | undefined): string {
        if (userId === undefined) {
            return "";
        }
        return gameManager.getCurrentGameScene().MapPlayersByKey.get(userId)?.playerName || followNameOf(userId);
    }

    function onKeyDown(e: KeyboardEvent) {
        // Escape answers "Not now" or cancels the request; it never stops a follow already going (it closes menus).
        if (e.key === "Escape" && $followStateStore === "requesting") {
            endFollow();
        }
    }

    function noteText(note: FollowNote): string {
        const person = note.person ? name(note.person.userId) || note.person.name : "";
        switch (note.kind) {
            case "saidNo":
                return $LL.follow.notes.saidNo({ name: person });
            case "noAnswer":
                return $LL.follow.notes.noAnswer({ name: person });
            case "nobodySaidYes":
                return $LL.follow.notes.nobodySaidYes();
            case "cancelled":
                return $LL.follow.notes.cancelled({ leader: person });
            case "stoppedLeading":
                return $LL.follow.notes.stoppedLeading({ leader: person });
            case "timedOut":
                return $LL.follow.notes.timedOut();
        }
    }

    function answerText(answer: FollowAnswer): string {
        switch (answer) {
            case "waiting":
                return $LL.follow.request.state.waiting();
            case "following":
                return $LL.follow.request.state.following();
            case "declined":
                return $LL.follow.request.state.declined();
        }
    }

    // How far along the trip is: how much of the distance there was when it set off is behind us.
    let progress = 0;
    let measuredTrip: string | undefined;
    let fullDistance = 0;

    function measure() {
        const trip = $guideTripStore;
        const player = gameManager.getCurrentGameScene().CurrentPlayer;
        if (!trip || !player) {
            return;
        }
        const distance = Math.hypot(trip.x - player.x, trip.y - player.y);
        if (measuredTrip !== trip.tripId) {
            measuredTrip = trip.tripId;
            fullDistance = distance;
        }
        progress = fullDistance > 0 ? Math.min(1, Math.max(0, 1 - distance / fullDistance)) : 0;
    }

    const measureTimer = setInterval(measure, 250);
    onDestroy(() => clearInterval(measureTimer));

    function keepGoing() {
        const trip = $guideTripStore;
        if (!trip) {
            return;
        }
        const gameScene = gameManager.getCurrentGameScene();
        const guide = gameScene.MapPlayersByKey.get(trip.guide);
        const spot = guide ? { x: guide.x, y: guide.y } : { x: trip.x, y: trip.y };
        gameScene.moveTo(spot, true).catch((e) => console.warn(e));
    }

    function walkMeThere() {
        const trip = $guideTripStore;
        if (!trip) {
            return;
        }
        gameManager
            .getCurrentGameScene()
            .moveTo({ x: trip.x, y: trip.y }, true)
            .catch((e) => console.warn(e));
        closeGuide();
    }

    // The bar empties over the 30 seconds to answer, from wherever it is when the card appears.
    $: remainingMs =
        $followRequestStartedAtStore === undefined
            ? 0
            : Math.max(0, $followRequestStartedAtStore + FOLLOW_REQUEST_TIMEOUT_MS - Date.now());

    $: isLeader = $followRoleStore === "leader";
    $: leader = isLeader ? undefined : $followUsersStore[0];
    $: several = $followAskedStore.length > 1;
    // The guide's bar stands in for the follow pill about them.
    $: trip = $guideTripStore;
    $: showGuide =
        trip !== undefined &&
        $followStateStore !== "requesting" &&
        !($followStateStore === "active" && (isLeader || leader !== trip.guide));
    $: followingText =
        $followUsersStore.length === 1
            ? $LL.follow.interactStatus.followed.one({ follower: name($followUsersStore[0]) })
            : $followUsersStore.length === 2
            ? $LL.follow.interactStatus.followed.two({
                  firstFollower: name($followUsersStore[0]),
                  secondFollower: name($followUsersStore[1]),
              })
            : $LL.follow.interactStatus.followed.many({
                  followers: $followUsersStore.slice(0, -1).map(name).join(", "),
                  lastFollower: name($followUsersStore[$followUsersStore.length - 1]),
              });
</script>

<svelte:window on:keydown={onKeyDown} />

<!-- On a phone the guide's bar starts at the physical left, in RTL too: the thumbs-up button is at the physical right. -->
<div
    class="follow-popup flex w-full justify-center text-white {showGuide
        ? 'mobile:justify-start mobile:rtl:justify-end mobile:pr-20'
        : ''}"
>
    {#if $followStateStore === "requesting"}
        <!-- The card: the leader waiting for answers, or the question to the one asked. -->
        <div
            class="u-surface pointer-events-auto w-full mobile:mx-1 sm:w-[400px] overflow-hidden rounded-2xl text-start"
            role="dialog"
            aria-labelledby="follow-card-title"
            data-testid="follow-card"
        >
            {#if isLeader}
                <div class="flex items-center gap-3 px-4 pt-3.5 {several ? 'pb-2' : 'pb-3'}">
                    {#if $followAskedStore.length === 1}
                        <FollowWoka userId={$followAskedStore[0].userId} />
                    {/if}
                    <div class="min-w-0">
                        <p id="follow-card-title" class="m-0 text-base font-semibold normal-case leading-[22px]">
                            {#if $followAskedStore.length === 1}
                                {$LL.follow.request.titleOne({
                                    name: name($followAskedStore[0].userId) || $followAskedStore[0].name,
                                })}
                            {:else if several}
                                {$LL.follow.request.titleMany({ count: $followAskedStore.length })}
                            {:else}
                                {$LL.follow.interactStatus.waitingFollowers()}
                            {/if}
                        </p>
                        <p class="follow-muted m-0 mt-0.5 text-[13px] leading-[18px]">
                            {several ? $LL.follow.request.anyone() : $LL.follow.request.waiting()}
                        </p>
                    </div>
                </div>
                {#if several}
                    <ul class="m-0 list-none px-4 pb-2.5" data-testid="follow-asked-list">
                        {#each $followAskedStore as person (person.userId)}
                            <li
                                class="flex items-center gap-2.5 border-0 border-t border-solid border-white/[0.06] py-2 text-sm"
                            >
                                <FollowWoka userId={person.userId} small />
                                <span class="min-w-0 flex-1 truncate">{name(person.userId) || person.name}</span>
                                <span
                                    class="flex-none text-xs follow-answer-{person.answer}"
                                    data-testid="follow-answer-{person.answer}">{answerText(person.answer)}</span
                                >
                            </li>
                        {/each}
                    </ul>
                {/if}
            {:else}
                <div class="flex items-center gap-3 px-4 pb-3 pt-3.5">
                    {#if leader !== undefined}
                        <FollowWoka userId={leader} />
                    {/if}
                    <div class="min-w-0">
                        <p id="follow-card-title" class="m-0 text-base font-semibold normal-case leading-[22px]">
                            {$LL.follow.question.title({ leader: name(leader) })}
                        </p>
                        <p class="follow-muted m-0 mt-0.5 text-[13px] leading-[18px]">
                            {$LL.follow.question.desc({ leader: name(leader) })}
                        </p>
                    </div>
                </div>
            {/if}

            <div class="mx-4 mb-3 h-[3px] overflow-hidden rounded-sm bg-white/[0.08]" aria-hidden="true">
                {#key $followRequestStartedAtStore}
                    <i
                        class="follow-countdown block h-full origin-left rtl:origin-right"
                        style="--follow-from: {remainingMs / FOLLOW_REQUEST_TIMEOUT_MS}; --follow-ms: {remainingMs}ms;"
                    />
                {/key}
            </div>

            <div class="flex gap-2 px-3 pb-3">
                {#if isLeader}
                    <button
                        type="button"
                        class="u-cta-secondary m-0 flex h-11 flex-1 items-center justify-center rounded-full px-4 text-sm font-bold"
                        data-testid="follow-cancel"
                        on:click={endFollow}>{$LL.follow.request.cancel()}</button
                    >
                {:else}
                    <button
                        type="button"
                        class="u-cta-secondary m-0 flex h-11 flex-1 items-center justify-center rounded-full px-4 text-sm font-bold"
                        data-testid="follow-decline"
                        on:click={endFollow}>{$LL.follow.question.notNow()}</button
                    >
                    <button
                        type="button"
                        class="u-cta m-0 flex h-11 flex-1 items-center justify-center rounded-full px-4 text-sm font-bold"
                        data-testid="follow-accept"
                        on:click={acceptFollowRequest}>{$LL.follow.question.follow()}</button
                    >
                {/if}
            </div>
        </div>
    {:else if showGuide && trip}
        <!-- Being taken somewhere: where to, whether they wait, and how it ended. -->
        <div
            class="u-surface pointer-events-auto relative flex min-w-0 max-w-full items-center gap-2.5 overflow-hidden rounded-full py-1.5 ps-2 text-sm font-semibold {trip.state ===
            'arrived'
                ? 'pe-4'
                : 'pe-1.5'} {trip.state === 'waiting' || trip.state === 'left'
                ? 'mobile:gap-1 mobile:ps-1.5 mobile:pe-1'
                : ''}"
            role="status"
            data-testid="guide-bar"
            data-state={trip.state}
        >
            <FollowWoka userId={trip.guide} fallbackName={trip.name} small />
            {#if trip.state === "going"}
                <div class="min-w-0">
                    <p class="m-0 truncate leading-[18px]">{$LL.follow.guide.to({ place: trip.place })}</p>
                    <p class="follow-muted m-0 truncate text-xs font-normal leading-4">
                        {$LL.follow.guide.with({ name: trip.name })}
                    </p>
                </div>
                <button
                    type="button"
                    class="u-cta-secondary m-0 flex h-8 flex-none items-center rounded-full px-3.5 text-[13px] font-bold"
                    data-testid="guide-stop"
                    on:click={endGuide}>{$LL.follow.stop()}</button
                >
                <span class="absolute inset-x-0 bottom-0 h-[3px] bg-white/[0.08]" aria-hidden="true">
                    <i class="guide-progress block h-full" style:width="{progress * 100}%" />
                </span>
            {:else if trip.state === "waiting"}
                <span class="min-w-0 truncate mobile:line-clamp-2 mobile:whitespace-normal mobile:leading-tight"
                    >{$LL.follow.guide.waiting({ name: trip.name })}</span
                >
                <button
                    type="button"
                    class="u-cta m-0 flex h-8 flex-none items-center rounded-full px-3.5 text-[13px] font-bold mobile:px-2.5"
                    data-testid="guide-keep-going"
                    on:click={keepGoing}>{$LL.follow.guide.keepGoing()}</button
                >
                <button
                    type="button"
                    class="u-cta-secondary m-0 flex h-8 w-8 flex-none items-center justify-center rounded-full p-0"
                    aria-label={$LL.follow.stop()}
                    data-testid="guide-stop"
                    on:click={endGuide}><IconX font-size="16" /></button
                >
            {:else if trip.state === "arrived"}
                <div class="min-w-0">
                    <p class="m-0 truncate leading-[18px]">{$LL.follow.guide.arrived()}</p>
                    <p class="follow-muted m-0 truncate text-xs font-normal leading-4">{trip.place}</p>
                </div>
            {:else}
                <span class="min-w-0 truncate mobile:line-clamp-2 mobile:whitespace-normal mobile:leading-tight">
                    {#if trip.reason === GuideTripReason.GUIDE_BLOCKED}
                        {$LL.follow.guide.cannotGetThere({ name: trip.name })}
                    {:else if trip.reason === GuideTripReason.GUIDE_TARGET_GONE}
                        {$LL.follow.guide.placeGone({ place: trip.place })}
                    {:else}
                        {$LL.follow.guide.left({ name: trip.name })}
                    {/if}
                </span>
                {#if trip.reason !== GuideTripReason.GUIDE_BLOCKED && trip.reason !== GuideTripReason.GUIDE_TARGET_GONE}
                    <button
                        type="button"
                        class="u-cta m-0 flex h-8 flex-none items-center rounded-full px-3.5 text-[13px] font-bold mobile:px-2.5"
                        data-testid="guide-walk-me"
                        on:click={walkMeThere}>{$LL.follow.guide.walkMeThere()}</button
                    >
                {/if}
                <button
                    type="button"
                    class="u-cta-secondary m-0 flex h-8 w-8 flex-none items-center justify-center rounded-full p-0"
                    aria-label={$LL.follow.guide.close()}
                    data-testid="guide-close"
                    on:click={closeGuide}><IconX font-size="16" /></button
                >
            {/if}
        </div>
    {:else if $followStateStore === "active"}
        <!-- Leading or following: a small pill, so the map stays clear. Stop ends it (for everyone, for a leader). -->
        <div
            class="u-surface pointer-events-auto flex min-w-0 max-w-full items-center gap-2.5 rounded-full py-1.5 pe-1.5 ps-2 text-sm font-semibold"
            data-testid="follow-pill"
        >
            {#if isLeader}
                {#if $followUsersStore.length > 0}
                    <FollowWoka userId={$followUsersStore[0]} small />
                {/if}
                <span class="min-w-0 truncate">{followingText}</span>
            {:else}
                {#if leader !== undefined}
                    <FollowWoka userId={leader} small />
                {/if}
                <span class="min-w-0 truncate">{$LL.follow.interactStatus.following({ leader: name(leader) })}</span>
            {/if}
            <button
                type="button"
                class="u-cta-secondary m-0 flex h-8 flex-none items-center rounded-full px-3.5 text-[13px] font-bold"
                data-testid="follow-stop"
                on:click={endFollow}>{$LL.follow.stop()}</button
            >
        </div>
    {:else if $followNoteStore}
        <!-- How it ended, for three seconds. -->
        <div
            class="u-surface flex min-w-0 max-w-full items-center gap-2.5 rounded-full py-2.5 pe-4 {$followNoteStore.person
                ? 'ps-2.5'
                : 'ps-4'} text-sm"
            role="status"
            data-testid="follow-note"
        >
            {#if $followNoteStore.person}
                <FollowWoka userId={$followNoteStore.person.userId} small />
            {/if}
            <span class="min-w-0 truncate">{noteText($followNoteStore)}</span>
        </div>
    {/if}
</div>

<style>
    .follow-muted {
        color: #b9b3d1;
    }
    .follow-answer-waiting {
        color: #b9b3d1;
    }
    .follow-answer-following {
        color: #86efac;
    }
    .follow-answer-declined {
        color: #fca5a5;
    }
    .guide-progress {
        background: linear-gradient(90deg, #8629fc, #4156f6);
        transition: width 250ms linear;
    }
    .follow-countdown {
        background: linear-gradient(90deg, #8629fc, #4156f6);
        transform: scaleX(0);
        animation: follow-countdown var(--follow-ms) linear forwards;
    }
    @keyframes follow-countdown {
        from {
            transform: scaleX(var(--follow-from));
        }
        to {
            transform: scaleX(0);
        }
    }
</style>
