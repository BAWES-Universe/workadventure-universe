<script lang="ts">
    import type { Readable } from "svelte/store";
    import { v4 as uuid } from "uuid";
    import * as Sentry from "@sentry/svelte";
    import { AvailabilityStatus } from "@workadventure/messages";
    import type { FriendSession } from "@workadventure/messages";
    import { LL, locale } from "../../../../i18n/i18n-svelte";
    import { getColorHexOfStatus } from "../../../Utils/AvailabilityStatus";
    import { analyticsClient } from "../../../Administration/AnalyticsClient";
    import { openDirectChatRoom } from "../../Utils";
    import { canOpenOrbit, openOrbitProfile } from "../../../external-modules/admin-api/index";
    import { adminDashboardActivatedStore } from "../../../Stores/MenuStore";
    import {
        RING_MS,
        invitesEnabledStore,
        outgoingRingsStore,
        ringClockStore,
        ringStore,
    } from "../../Stores/RingStore";
    import PersonActionButton from "./PersonActionButton.svelte";
    import FriendAvatar from "./FriendAvatar.svelte";
    import FriendMenuButton from "./FriendMenuButton.svelte";
    import type { PlacedFriend } from "./Friends";
    import { canLocateOnThisMap, isOnline, lastSeenDay, profileTakesFirstSpot } from "./Friends";
    import { statusLabel } from "./PersonStatus";
    import { goToPersonRoom, walkToPerson } from "./PersonNavigation";
    import { runFriendAction } from "./FriendActions";
    import { ringLine } from "./Ring";
    import {
        IconChevronDown,
        IconDoorIn,
        IconForbid,
        IconMessage,
        IconUserCircle,
        IconUserMinus,
        IconUsersPlus,
        IconWalk,
    } from "@wa-icons";

    /**
     * One friend in the Friends view: where they are (or that they hide it, or when they were last seen) and how
     * to reach them. Online: Walk to when they're here, Go when they're elsewhere and say where. Message second, and
     * Invite first in ⋮ (online only), the same row as everyone's. When there is neither Walk to nor Go (offline, or
     * they hide where they are), View profile takes the first spot instead and leaves ⋮, so Message stays put.
     */
    export let entry: PlacedFriend;
    /** Their woka, when they are in this world. */
    export let picture: Readable<string | undefined> | undefined = undefined;
    export let color: string | undefined = undefined;
    export let isMatrixChatEnabled = true;
    /** Where friends are can't be checked right now. */
    export let presenceUnavailable = false;
    export let highlighted = false;
    /** Tapping their Woka or name, for a friend who is here: show them on the map with their visit card. */
    export let openCard: (entry: PlacedFriend) => void = () => undefined;

    const statusId = `friend-status-${uuid()}`;
    $: friend = entry.friend;
    $: online = isOnline(entry.status);
    $: session = entry.session;
    $: canReach = online && !!session && !entry.locationUnknown;
    $: canWalk = canReach && canLocateOnThisMap(entry);
    $: canGo = canReach && entry.group !== "here";
    $: canMessage = isMatrixChatEnabled && !!friend.chatId;
    $: canRing = online;
    $: ring = ringLine($outgoingRingsStore.get(friend.uuid), $ringClockStore, RING_MS);
    $: canViewProfile = $adminDashboardActivatedStore && canOpenOrbit();
    $: profileButton = profileTakesFirstSpot(canViewProfile, canWalk, canGo);
    // Their other tabs, by room: the session to reach them at can come from the world's list, not from presence.
    $: otherSessions =
        !entry.locationUnknown && !presenceUnavailable
            ? (friend.presence?.sessions ?? []).filter((s) => s.playUri !== session?.playUri)
            : [];
    let sessionsOpen = false;

    function placeOf(s: FriendSession | undefined, group: PlacedFriend["group"]): string {
        if (!s) return "";
        const room = s.roomName || s.worldName;
        if (group === "here") return room ? $LL.chat.friends.placeHere({ room }) : $LL.chat.friends.inThisRoom();
        const where = s.worldName && s.worldName !== room ? s.worldName : s.universeName;
        return where ? $LL.chat.friends.place({ room, world: where }) : room;
    }

    $: line = ((): string => {
        if (ring) {
            if (ring.kind === "ringing") return $LL.chat.friends.ring.ringing({ seconds: ring.seconds });
            return $LL.chat.friends.ring[ring.kind]();
        }
        if (!online) {
            if (presenceUnavailable) return $LL.chat.friends.statusUnavailable();
            const when = lastSeenDay(friend.lastSeenAt || undefined, Date.now(), $locale);
            return when ? $LL.chat.friends.lastSeen({ when }) : $LL.chat.friends.offline();
        }
        const status = entry.status === AvailabilityStatus.ONLINE ? "" : statusLabel(entry.status, $LL);
        if (entry.locationUnknown)
            return status ? `${status} · ${$LL.chat.friends.online()}` : $LL.chat.friends.locationHidden();
        const place = placeOf(session, entry.group);
        return [status, place].filter(Boolean).join(" · ") || $LL.chat.friends.online();
    })();

    function open() {
        if (canWalk) openCard(entry);
    }

    function walk() {
        if (!session) return;
        analyticsClient.goToUser();
        walkToPerson({ uuid: friend.uuid, playUri: session.playUri });
    }

    function go(target: FriendSession | undefined = session) {
        if (!target) return;
        analyticsClient.goToUser();
        goToPersonRoom({ uuid: friend.uuid, playUri: target.playUri });
    }

    function message() {
        openDirectChatRoom(friend.chatId).catch((error) => {
            console.error("Error opening direct chat room:", error);
            Sentry.captureException(error);
        });
        analyticsClient.sendMessageFromUserList();
    }

    $: menuItems = [
        ...(canRing && $invitesEnabledStore
            ? [
                  {
                      key: "invite",
                      label: $LL.chat.friends.ring.ring(),
                      icon: IconUsersPlus,
                      act: () => ringStore.ring(friend.uuid, friend.name).catch((e) => console.error(e)),
                  },
              ]
            : []),
        ...(canViewProfile && !profileButton
            ? [
                  {
                      key: "profile",
                      label: $LL.chat.userList.viewProfile(),
                      icon: IconUserCircle,
                      act: () => openOrbitProfile(friend.uuid),
                  },
              ]
            : []),
        {
            key: "remove",
            label: $LL.chat.friends.removeFriend(),
            icon: IconUserMinus,
            danger: true,
            act: () => runFriendAction(friend.uuid, friend.name, "remove").catch((e) => console.error(e)),
        },
        {
            key: "block",
            label: $LL.chat.friends.block(),
            icon: IconForbid,
            danger: true,
            act: () => runFriendAction(friend.uuid, friend.name, "block").catch((e) => console.error(e)),
        },
    ];
</script>

<div class="flex flex-col px-2 pb-2" data-testid={`friend-${friend.name}`} data-friend={friend.uuid}>
    <div
        class="flex items-center gap-2 rounded px-2 py-2 transition-colors hover:bg-white/10"
        class:friend-highlight={highlighted}
    >
        <!-- A friend who is here: their Woka and name are a real button (keyboard and screen readers too) that shows
             them on the map with their visit card. The Woka is the same action for a pointer only, so it skips the
             tab order; the name is the one tab stop. Everyone else's Woka and name are plain, with nothing to open. -->
        <svelte:element
            this={canWalk ? "button" : "div"}
            type={canWalk ? "button" : undefined}
            tabindex={canWalk ? -1 : undefined}
            aria-hidden={canWalk ? "true" : undefined}
            class="m-0 shrink-0 border-0 bg-transparent p-0"
            class:cursor-pointer={canWalk}
            on:click|stopPropagation={open}
            data-testid={`friend-avatar-${friend.name}`}
        >
            <FriendAvatar {picture} {color} dim={!online} />
        </svelte:element>
        <div class="ms-1 flex min-w-0 flex-auto flex-col" class:opacity-60={!online}>
            <svelte:element
                this={canWalk ? "button" : "div"}
                type={canWalk ? "button" : undefined}
                role={canWalk ? "button" : "presentation"}
                aria-label={canWalk ? $LL.chat.userList.locateUser({ userName: friend.name }) : undefined}
                aria-describedby={canWalk ? statusId : undefined}
                class="m-0 flex min-w-0 flex-col border-0 bg-transparent p-0 text-start text-inherit {canWalk
                    ? 'cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-secondary'
                    : ''}"
                on:click|stopPropagation={open}
                data-testid={`friend-name-${friend.name}`}
            >
                <span class="truncate text-sm font-bold text-white" title={friend.name}>{friend.name}</span>
                <span class="flex min-w-0 items-center gap-1 text-xs text-white/70">
                    {#if online}
                        <span
                            class="h-1.5 w-1.5 shrink-0 rounded-full"
                            style="background:{getColorHexOfStatus(entry.status)}"
                            aria-hidden="true"
                        />
                    {/if}
                    <span id={statusId} class="truncate">{line}</span>
                </span>
            </svelte:element>
            {#if otherSessions.length > 0}
                <button
                    type="button"
                    class="m-0 mt-1 flex [@media(pointer:coarse)]:mt-3 [@media(pointer:coarse)]:mb-1 [@media(pointer:coarse)]:relative [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:inset-x-0 [@media(pointer:coarse)]:after:-inset-y-3 [@media(pointer:coarse)]:after:content-[''] w-fit items-center gap-1 rounded border-0 bg-white/10 px-1.5 py-0.5 text-xxs font-semibold text-white/80 hover:bg-white/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-secondary"
                    aria-expanded={sessionsOpen}
                    aria-label={sessionsOpen
                        ? $LL.chat.peopleTab.hideSessions({ userName: friend.name })
                        : $LL.chat.peopleTab.showSessions({ userName: friend.name, count: otherSessions.length + 1 })}
                    on:click|stopPropagation={() => (sessionsOpen = !sessionsOpen)}
                >
                    {$LL.chat.peopleTab.sessions({ count: otherSessions.length + 1 })}
                    <IconChevronDown
                        font-size="12"
                        class="transition-transform {sessionsOpen ? '' : '-rotate-90 rtl:rotate-90'}"
                    />
                </button>
            {/if}
        </div>
        <div class="flex shrink-0 items-center gap-1">
            {#if canWalk}
                <PersonActionButton
                    primary
                    label={$LL.chat.userList.walkTo()}
                    ariaLabel={$LL.chat.userList.walkToUser({ userName: friend.name })}
                    testId={`friend-walk-${friend.name}`}
                    on:click={walk}
                >
                    <IconWalk font-size="20" />
                </PersonActionButton>
            {:else if canGo}
                <PersonActionButton
                    primary
                    label={$LL.chat.friends.go()}
                    ariaLabel={$LL.chat.friends.goToFriend({ userName: friend.name })}
                    testId={`friend-go-${friend.name}`}
                    on:click={() => go()}
                >
                    <IconDoorIn font-size="20" />
                </PersonActionButton>
            {:else if profileButton}
                <PersonActionButton
                    label={$LL.chat.userList.viewProfile()}
                    ariaLabel={$LL.chat.userList.viewProfile()}
                    testId={`friend-profile-${friend.name}`}
                    on:click={() => openOrbitProfile(friend.uuid)}
                >
                    <IconUserCircle font-size="20" />
                </PersonActionButton>
            {/if}
            {#if canMessage}
                <PersonActionButton
                    label={$LL.chat.userList.message()}
                    ariaLabel={$LL.chat.userList.messageUser({ userName: friend.name })}
                    testId={`friend-message-${friend.name}`}
                    on:click={message}
                >
                    <IconMessage font-size="20" />
                </PersonActionButton>
            {/if}
            <FriendMenuButton
                label={$LL.chat.userList.moreActions({ userName: friend.name })}
                testId={`friend-more-${friend.name}`}
                items={menuItems}
            />
        </div>
    </div>
    {#if sessionsOpen && otherSessions.length > 0}
        <ul class="m-0 list-none p-0 ps-11">
            {#each otherSessions as other, index (other.playUri + index)}
                <li class="flex items-center gap-2 px-2 py-1 [@media(pointer:coarse)]:py-2 text-xs text-white/70">
                    <span
                        class="h-1.5 w-1.5 shrink-0 rounded-full"
                        style="background:{getColorHexOfStatus(other.availabilityStatus)}"
                        aria-hidden="true"
                    />
                    <span class="min-w-0 flex-auto truncate">{placeOf(other, "otherWorlds")}</span>
                    <button
                        type="button"
                        class="u-cta-secondary m-0 flex h-7 [@media(pointer:coarse)]:relative [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:inset-x-0 [@media(pointer:coarse)]:after:-inset-y-[9px] [@media(pointer:coarse)]:after:content-[''] shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-bold"
                        on:click={() => go(other)}
                    >
                        <IconDoorIn font-size="14" />
                        {$LL.chat.friends.go()}
                    </button>
                </li>
            {/each}
        </ul>
    {/if}
</div>

<style>
    .friend-highlight {
        background: rgba(134, 41, 252, 0.18);
        transition: background-color 1.2s ease;
    }
</style>
