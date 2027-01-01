<script lang="ts" context="module">
    // Where the People list was scrolled to when it last closed (in memory, for this visit).
    let lastScrollTop = 0;
</script>

<script lang="ts">
    import { onDestroy, onMount, tick } from "svelte";
    import { get } from "svelte/store";
    import type { Readable } from "svelte/store";
    import type { AvailabilityStatus } from "@workadventure/messages";
    import type { PictureStore } from "../../../Stores/PictureStore";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import type { ChatUser } from "../../Connection/ChatConnection";
    import { LL } from "../../../../i18n/i18n-svelte";
    import { chatSearchBarValue, peopleSectionsOpenStore, peopleViewStore } from "../../Stores/ChatStore";
    import type { UserProviderMerger, UsersByRoom } from "../../UserProviderMerger/UserProviderMerger";
    import InviteFooter from "../InviteFooter.svelte";
    import { peopleCardReturn } from "../../Stores/PeopleCardReturnStore";
    import { searchesForBots } from "../../Bricks/Brick";
    import { createColourByChatIdStore, createWokaByChatIdStore, personColour } from "../../Stores/ChatUserWokaStore";
    import { currentChatPeople, requestChatPerson } from "../../Stores/ChatPeopleLookup";
    import { fold } from "../../../Utils/foldTransition";
    import {
        friendsEnabledStore,
        friendsPresenceUnavailableStore,
        friendsStore,
        relationshipsStore,
    } from "../../Stores/FriendsStore";
    import { countPeopleAndBots, countPeopleElsewhere } from "../../UserProvider/WorldUserProvider";
    import { matchesPeopleSearch } from "./PeopleSearch";
    import UserList from "./UserList.svelte";
    import PeopleAndBots from "./PeopleAndBots.svelte";
    import type { SelfIdentity } from "./PersonActions";
    import type { PersonGroup } from "./PersonSessions";
    import { groupSessions, sessionCount, splitBots } from "./PersonSessions";
    import PeopleChips from "./PeopleChips.svelte";
    import FriendsList from "./FriendsList.svelte";
    import FriendRequests from "./FriendRequests.svelte";
    import FriendFaces from "./FriendFaces.svelte";
    import UniverseSearch from "./UniverseSearch.svelte";
    import type { ListedPerson, WorldSighting } from "./Friends";
    import { chatIdsToAsk, onlineFriendsCount, otherWorldFaces, placeFriends, savedLook } from "./Friends";
    import { createLayerPictures } from "./LayerPictures";
    import { friendNoticeStore } from "./FriendActions";
    import { IconChevronDown, IconMapPin } from "@wa-icons";

    /**
     * The People tab: the room you're in first ("Test · 3 here", you at the top), then everyone else online in
     * this world under the name of their room, then those in a room kept from you, just as "Online", then the
     * world's members who aren't online,
     * folded shut with a line saying who they are. Searching unfolds whatever matches.
     * Each person is one row however many sessions they have open; the counts still count sessions.
     * In each room, bots are listed after the people, in a group of their own.
     * Signed-in players also get Everyone | Friends | Requests chips: friends come first in each section with a
     * badge, friends in other worlds sit in one row of faces on top, and a search can reach all of Universe.
     */
    export let userProviderMerger: UserProviderMerger;

    const USERS_BY_ROOM_LIMITATION = 200;

    type Person = PersonGroup<ChatUser>;

    interface RoomGroup {
        key: string;
        name: string;
        people: Person[];
    }

    const gameScene = gameManager.getCurrentGameScene();
    const isMatrixChatEnabled = gameScene.room.isMatrixChatEnabled;
    const currentRoomUrl = gameScene.roomUrl;
    const mapRoomName = gameScene.room.roomName?.trim();

    // Two readings of who is there: what the search found (the rows), and everyone, whatever is typed (the counts).
    $: foundByRoom = userProviderMerger.usersByRoomStore;
    $: usersByRoom = userProviderMerger.allUsersByRoomStore;
    $: query = $chatSearchBarValue.trim().toLocaleLowerCase();
    $: isSearching = query !== "";
    // "Bot" and "Brick" are the same word (game #1995): either one, typed whole, finds every bot whatever its name.
    $: findsBots = searchesForBots(query);

    let listElement: HTMLDivElement | undefined;

    // Back from a person's card on a phone: the list is where it was left.
    onMount(async () => {
        if (!peopleCardReturn.takeScrollRestore()) return;
        await tick();
        if (listElement) listElement.scrollTop = lastScrollTop;
    });
    onDestroy(() => {
        lastScrollTop = listElement?.scrollTop ?? 0;
    });

    function matches(user: ChatUser): boolean {
        return matchesPeopleSearch(user, query, findsBots);
    }

    function statusOf(user: ChatUser): AvailabilityStatus | undefined {
        return get(user.availabilityStatus);
    }

    function myIdentity(): SelfIdentity {
        return {
            spaceUserId: gameScene.connection?.getSpaceUserId(),
            chatId: localUserStore.getChatId() ?? undefined,
            uuid: localUserStore.getLocalUser()?.uuid,
        };
    }

    // You first, then your friends, then everyone by name.
    function sortPeople(people: Person[], friends: ReadonlySet<string>): Person[] {
        const isFriend = (person: Person) => (person.primary.uuid ? friends.has(person.primary.uuid) : false);
        return [...people].sort((a, b) => {
            if (a.isMe) return -1;
            if (b.isMe) return 1;
            const friendOrder = Number(isFriend(b)) - Number(isFriend(a));
            if (friendOrder !== 0) return friendOrder;
            return a.primary.username?.localeCompare(b.primary.username || "") || -1;
        });
    }

    // Search first, then cap what is rendered: someone past the first 200 can still be found, and counts stay true.
    function shown(people: Person[]): Person[] {
        return people.filter((person) => matches(person.primary)).slice(0, USERS_BY_ROOM_LIMITATION);
    }

    function roomNameOf(playUri: string, roomName: string | undefined): string {
        if (roomName?.trim()) return roomName.trim();
        try {
            return new URL(playUri, window.location.href).pathname;
        } catch {
            return playUri;
        }
    }

    // Counts are of sessions (one per open tab or device), before the search filters them: "6 people · 21 bots" is
    // unchanged by typing. People and bots are counted apart (#1389), and Elsewhere counts people only (#1396).
    $: hereEntry = $usersByRoom.get(currentRoomUrl);
    $: hereCount = countPeopleAndBots(hereEntry?.users ?? []);
    $: hereCountText =
        hereCount.bots > 0
            ? `${$LL.chat.peopleTab.countPeople({ count: hereCount.people })} · ${$LL.chat.peopleTab.countBots({
                  count: hereCount.bots,
              })}`
            : $LL.chat.peopleTab.countPeople({ count: hereCount.people });
    $: hereName = hereEntry?.roomName?.trim() || mapRoomName || $LL.chat.peopleTab.thisRoom();
    $: elsewhereCount = countPeopleElsewhere($usersByRoom, currentRoomUrl);

    // Rows are of people: all the sessions of one account make one row, shown with the room of its primary session
    // (this tab for you, one on this map when there is one).
    function onlineIn(byRoom: UsersByRoom): Person[] {
        return groupSessions(
            Array.from(byRoom.entries())
                .filter(([playUri]) => playUri !== undefined)
                .flatMap(([, entry]) => entry.users),
            myIdentity(),
            currentRoomUrl,
            statusOf
        );
    }
    $: onlinePeople = onlineIn($usersByRoom);
    $: foundOnline = onlineIn($foundByRoom);

    $: friendUuids = new Set(
        Array.from($relationshipsStore.entries())
            .filter(([, relationship]) => relationship === "friends")
            .map(([uuid]) => uuid)
    );

    $: hereAll = sortPeople(
        onlinePeople.filter((person) => person.primary.playUri === currentRoomUrl),
        friendUuids
    );
    $: hereShown = shown(
        sortPeople(
            foundOnline.filter((person) => person.primary.playUri === currentRoomUrl),
            friendUuids
        )
    );

    function otherRooms(people: Person[], byRoom: UsersByRoom, friends: ReadonlySet<string>): RoomGroup[] {
        return Array.from(
            people
                .filter((person) => person.primary.playUri !== currentRoomUrl && person.primary.playUri !== "")
                .reduce((groups, person) => {
                    const uri = person.primary.playUri ?? "";
                    const group = groups.get(uri) ?? {
                        key: uri,
                        name: roomNameOf(uri, byRoom.get(uri)?.roomName ?? person.primary.roomName),
                        people: [],
                    };
                    group.people.push(person);
                    groups.set(uri, group);
                    return groups;
                }, new Map<string, RoomGroup>())
                .values()
        )
            .map((group) => ({ ...group, people: sortPeople(group.people, friends) }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }
    $: elsewhereGroups = otherRooms(onlinePeople, $usersByRoom, friendUuids);
    $: elsewhereShown = otherRooms(foundOnline, $foundByRoom, friendUuids)
        .map((group) => ({
            ...group,
            all: elsewhereGroups.find((everyone) => everyone.key === group.key)?.people ?? group.people,
            people: shown(group.people),
        }))
        .filter((group) => group.people.length > 0);

    // In a room kept from you: online, with no room to head them by and nothing to say they are together.
    $: onlineAll = sortPeople(
        onlinePeople.filter((person) => person.primary.playUri === ""),
        friendUuids
    );
    $: onlineShown = shown(
        sortPeople(
            foundOnline.filter((person) => person.primary.playUri === ""),
            friendUuids
        )
    );
    $: onlineCount = sessionCount(splitBots(onlineAll).people);

    $: offlineCount = $usersByRoom.get(undefined)?.users.length ?? 0;
    $: offlineAll = sortPeople(
        groupSessions($usersByRoom.get(undefined)?.users ?? [], myIdentity(), currentRoomUrl, statusOf),
        friendUuids
    );
    // Found by their own list: the world's members are searched on the server, which gives only the first few of them.
    $: offlineShown = shown(
        sortPeople(
            groupSessions($foundByRoom.get(undefined)?.users ?? [], myIdentity(), currentRoomUrl, statusOf),
            friendUuids
        )
    );

    // Searching unfolds the sections that match; clearing the search goes back to what you had unfolded.
    $: elsewhereOpen = isSearching ? elsewhereShown.length > 0 : $peopleSectionsOpenStore.elsewhere;
    $: onlineOpen = isSearching ? onlineShown.length > 0 : $peopleSectionsOpenStore.online;
    $: offlineOpen = isSearching ? offlineShown.length > 0 : $peopleSectionsOpenStore.offline;
    $: nothingMatches =
        isSearching &&
        hereShown.length === 0 &&
        elsewhereShown.length === 0 &&
        onlineShown.length === 0 &&
        offlineShown.length === 0;

    // Friends. Guests only ever see Everyone.
    $: friendsList = $friendsStore.status === "signedOut" ? undefined : $friendsStore.list;
    $: showRequests = (friendsList?.incoming.length ?? 0) + (friendsList?.outgoing.length ?? 0) > 0;
    $: view = $friendsEnabledStore ? $peopleViewStore : "everyone";
    // The last request answered: Requests goes away, and so does its view.
    $: if ($friendsStore.status === "ready" && $peopleViewStore === "requests" && !showRequests) {
        peopleViewStore.set("everyone");
    }

    // Friends online in this world, as the world's own list sees them (by account, their primary session).
    $: worldSightings = new Map<string, WorldSighting & { person: Person }>(
        onlinePeople
            .filter((person) => !person.isMe && person.primary.uuid && person.primary.playUri !== undefined)
            .map((person) => [
                person.primary.uuid ?? "",
                {
                    person,
                    playUri: person.primary.playUri ?? "",
                    // This room only by a real name: an unnamed map's own name is only its link.
                    roomName:
                        person.primary.playUri === currentRoomUrl
                            ? hereEntry?.roomName?.trim() || mapRoomName || ""
                            : person.primary.playUri
                            ? roomNameOf(
                                  person.primary.playUri,
                                  $usersByRoom.get(person.primary.playUri)?.roomName ?? person.primary.roomName
                              )
                            : "",
                    status: statusOf(person.primary) ?? 0,
                },
            ])
    );
    $: placedFriends = placeFriends(
        friendsList?.friends ?? [],
        currentRoomUrl,
        (uuid) => worldSightings.get(uuid),
        !$friendsPresenceUnavailableStore
    );
    $: faces = otherWorldFaces(placedFriends);

    // Friends and requests the world isn't showing right now (offline, or in another world) keep their woka: the one
    // the world's member list saved, else the one Orbit draws for them, the same picture their direct chat shows. Its
    // background is from their name, as the game picks it online.
    const wokaByChatId = createWokaByChatIdStore(Promise.resolve(userProviderMerger), currentChatPeople()?.store);
    const colourByChatId = createColourByChatIdStore(Promise.resolve(userProviderMerger));
    $: friendsByUuid = new Map(
        [...(friendsList?.friends ?? []), ...(friendsList?.incoming ?? []), ...(friendsList?.outgoing ?? [])].map(
            (person) => [person.uuid, person]
        )
    );
    type Look = { picture?: Readable<string | undefined>; color?: string };
    function looks(
        sightings: typeof worldSightings,
        listed: typeof friendsByUuid,
        wokas: Map<string, PictureStore>,
        colours: Map<string, string>
    ): (uuid: string) => Look {
        return (uuid) => lookOfPerson(sightings, listed.get(uuid), uuid, wokas, colours);
    }
    function lookOfPerson(
        sightings: typeof worldSightings,
        listed: ListedPerson | undefined,
        uuid: string,
        wokas: Map<string, PictureStore>,
        colours: Map<string, string>
    ): Look {
        const person = sightings.get(uuid)?.person;
        if (person) return { picture: person.primary.pictureStore, color: person.primary.color ?? undefined };
        return savedLook(
            listed,
            wokas,
            (chatId, name) => personColour(colours, chatId, name),
            (found) => layerPicture(found)
        );
    }
    // Orbit sends the Woka of friends and requests as layers, drawn as they are; a chat ID lookup is only the fallback.
    const layerPicture = createLayerPictures();
    $: lookOf = looks(worldSightings, friendsByUuid, $wokaByChatId, $colourByChatId);
    // The same look for a search result, which isn't on the friends list: its own chat ID, from Orbit's answer.
    function looksOfFound(
        sightings: typeof worldSightings,
        wokas: Map<string, PictureStore>,
        colours: Map<string, string>
    ): (person: ListedPerson) => Look {
        return (person) => lookOfPerson(sightings, person, person.uuid, wokas, colours);
    }
    $: lookOfFound = looksOfFound(worldSightings, $wokaByChatId, $colourByChatId);
    // Asked once per person while People is open, only for those shown: the Friends or Requests view, or the faces.
    const askedChatIds = new Set<string>();
    $: for (const chatId of chatIdsToAsk(
        view === "friends"
            ? placedFriends.map((entry) => entry.friend)
            : view === "requests"
            ? [...(friendsList?.incoming ?? []), ...(friendsList?.outgoing ?? [])]
            : faces.map((entry) => entry.friend),
        (uuid) => worldSightings.has(uuid),
        askedChatIds
    ))
        requestChatPerson(chatId);

    let highlightUuid: string | undefined;
    let highlightTimer: ReturnType<typeof setTimeout> | undefined;
    async function openFriend(uuid: string | undefined) {
        peopleViewStore.set("friends");
        highlightUuid = uuid;
        if (highlightTimer) clearTimeout(highlightTimer);
        highlightTimer = setTimeout(() => (highlightUuid = undefined), 2400);
        await tick();
        if (uuid)
            listElement?.querySelector(`[data-friend="${CSS.escape(uuid)}"]`)?.scrollIntoView({ block: "center" });
        else if (listElement) listElement.scrollTop = 0;
    }
    onDestroy(() => {
        if (highlightTimer) clearTimeout(highlightTimer);
    });

    function toggle(section: "elsewhere" | "online" | "offline") {
        peopleSectionsOpenStore.update((open) => ({ ...open, [section]: !open[section] }));
    }
</script>

<div class="relative flex flex-col h-full">
    {#if $friendsEnabledStore}
        <PeopleChips
            onlineFriendsCount={onlineFriendsCount(placedFriends)}
            incomingCount={friendsList?.incoming.length ?? 0}
            {showRequests}
        />
    {/if}
    <div bind:this={listElement} class="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-2" data-testid="peopleList">
        {#if $friendNoticeStore}
            <p
                class="u-glass mx-4 mb-2 rounded-2xl px-3 py-2 text-sm text-white/85"
                role="status"
                data-testid="friendNotice"
            >
                {$friendNoticeStore}
            </p>
        {/if}
        {#if view === "friends"}
            <FriendsList
                placed={placedFriends}
                {lookOf}
                {query}
                presenceUnavailable={$friendsPresenceUnavailableStore}
                {highlightUuid}
                {isMatrixChatEnabled}
            />
        {:else if view === "requests"}
            <FriendRequests
                incoming={friendsList?.incoming ?? []}
                outgoing={friendsList?.outgoing ?? []}
                {query}
                {lookOf}
            />
        {:else}
            {#if !isSearching}
                <FriendFaces {faces} {lookOf} on:open={(event) => openFriend(event.detail)} />
            {/if}
            {#if isSearching ? hereShown.length > 0 : hereAll.length > 0}
                <section class="flex flex-col" data-testid="peopleHere">
                    <h3
                        class="m-0 flex h-12 items-center gap-2.5 px-4 pt-1 text-sm font-bold text-white"
                        data-testid="peopleHereTitle"
                    >
                        <span class="u-live-dot shrink-0" aria-hidden="true" />
                        <span class="truncate">{hereName}</span>
                        <span class="u-count shrink-0 font-normal">{hereCountText}</span>
                    </h3>
                    <PeopleAndBots
                        all={hereAll}
                        shown={hereShown}
                        {isMatrixChatEnabled}
                        {isSearching}
                        testId="peopleHere"
                    />
                </section>
            {/if}

            {#if isSearching ? elsewhereShown.length > 0 : elsewhereGroups.length > 0}
                <section class="flex flex-col" data-testid="peopleElsewhere">
                    <button
                        type="button"
                        class="people-section-toggle group m-0 flex h-11 w-full items-center gap-2.5 rounded-none px-4 text-start text-sm font-bold text-white/85 hover:bg-white/5 hover:text-white focus:outline-none focus-visible:bg-white/5"
                        aria-expanded={elsewhereOpen}
                        aria-label={(elsewhereOpen ? $LL.chat.peopleTab.collapse : $LL.chat.peopleTab.expand)({
                            section: $LL.chat.peopleTab.elsewhere(),
                        })}
                        data-testid="peopleElsewhereToggle"
                        on:click={() => toggle("elsewhere")}
                    >
                        <span class="u-eyebrow truncate">{$LL.chat.peopleTab.elsewhere()}</span>
                        <span class="u-count shrink-0">{elsewhereCount}</span>
                        <span class="grow" />
                        <IconChevronDown
                            font-size="18"
                            class="shrink-0 text-white/60 transition-transform duration-200 ease-out {elsewhereOpen
                                ? ''
                                : '-rotate-90 rtl:rotate-90'}"
                        />
                    </button>
                    {#if elsewhereOpen}
                        <div class="flex flex-col" transition:fold>
                            {#each elsewhereShown as group (group.key)}
                                <div
                                    class="flex items-center gap-2 px-4 pt-1.5 pb-0.5 text-xs font-semibold text-white/60"
                                >
                                    <IconMapPin font-size="13" class="shrink-0 text-white/40" aria-hidden="true" />
                                    <span class="truncate">{group.name}</span>
                                </div>
                                <PeopleAndBots
                                    all={group.all}
                                    shown={group.people}
                                    {isMatrixChatEnabled}
                                    {isSearching}
                                    peopleHeader={false}
                                    testId="peopleElsewhere"
                                />
                            {/each}
                        </div>
                    {/if}
                </section>
            {/if}

            {#if isSearching ? onlineShown.length > 0 : onlineAll.length > 0}
                <section class="flex flex-col" data-testid="peopleOnline">
                    <button
                        type="button"
                        class="people-section-toggle group m-0 flex h-11 w-full items-center gap-2.5 rounded-none px-4 text-start text-sm font-bold text-white/85 hover:bg-white/5 hover:text-white focus:outline-none focus-visible:bg-white/5"
                        aria-expanded={onlineOpen}
                        aria-label={(onlineOpen ? $LL.chat.peopleTab.collapse : $LL.chat.peopleTab.expand)({
                            section: $LL.chat.friends.online(),
                        })}
                        data-testid="peopleOnlineToggle"
                        on:click={() => toggle("online")}
                    >
                        <span class="u-eyebrow truncate">{$LL.chat.friends.online()}</span>
                        <span class="u-count shrink-0">{onlineCount}</span>
                        <span class="grow" />
                        <IconChevronDown
                            font-size="18"
                            class="shrink-0 text-white/60 transition-transform duration-200 ease-out {onlineOpen
                                ? ''
                                : '-rotate-90 rtl:rotate-90'}"
                        />
                    </button>
                    {#if onlineOpen}
                        <div class="flex flex-col" transition:fold>
                            <PeopleAndBots
                                all={onlineAll}
                                shown={onlineShown}
                                {isMatrixChatEnabled}
                                {isSearching}
                                peopleHeader={false}
                                testId="peopleOnline"
                            />
                        </div>
                    {/if}
                </section>
            {/if}

            {#if isSearching ? offlineShown.length > 0 : offlineAll.length > 0}
                <section class="flex flex-col" data-testid="peopleOffline">
                    <button
                        type="button"
                        class="people-section-toggle group m-0 flex h-11 w-full items-center gap-2.5 rounded-none px-4 text-start text-sm font-bold text-white/85 hover:bg-white/5 hover:text-white focus:outline-none focus-visible:bg-white/5"
                        aria-expanded={offlineOpen}
                        aria-label={(offlineOpen ? $LL.chat.peopleTab.collapse : $LL.chat.peopleTab.expand)({
                            section: $LL.chat.peopleTab.offline(),
                        })}
                        data-testid="peopleOfflineToggle"
                        on:click={() => toggle("offline")}
                    >
                        <span class="u-eyebrow truncate">{$LL.chat.peopleTab.offline()}</span>
                        <span class="u-count shrink-0">{offlineCount}</span>
                        <span class="grow" />
                        <IconChevronDown
                            font-size="18"
                            class="shrink-0 text-white/60 transition-transform duration-200 ease-out {offlineOpen
                                ? ''
                                : '-rotate-90 rtl:rotate-90'}"
                        />
                    </button>
                    {#if offlineOpen}
                        <div class="flex flex-col" transition:fold>
                            <p class="m-0 px-4 pb-2 text-xs text-white/50">{$LL.chat.peopleTab.offlineHint()}</p>
                            <UserList people={offlineShown} {isMatrixChatEnabled} />
                        </div>
                    {/if}
                </section>
            {/if}

            {#if isSearching && $friendsEnabledStore}
                <UniverseSearch
                    query={$chatSearchBarValue.trim()}
                    nothingHere={nothingMatches}
                    lookOf={lookOfFound}
                    inWorld={(uuid) => worldSightings.has(uuid)}
                />
            {:else if nothingMatches}
                <p class="m-0 px-4 py-6 text-center text-sm text-white/50" data-testid="peopleNoResults">
                    {$LL.chat.oneList.noResultsPeople()}
                </p>
            {/if}
        {/if}
    </div>
    <InviteFooter />
</div>
