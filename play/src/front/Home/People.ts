import type { Readable } from "svelte/store";
import { derived, readable } from "svelte/store";
import type { Friend } from "@workadventure/messages";
import { AvailabilityStatus } from "@workadventure/messages";
import type { ChatUser } from "../Chat/Connection/ChatConnection";
import type { FriendsState } from "../Chat/Stores/FriendsStore";
import { friendsStore } from "../Chat/Stores/FriendsStore";
import { sameRoom } from "../Chat/Components/Room/DirectChat/PartnerNowIn";
import { localUserStore } from "../Connection/LocalUserStore";
import type { UsersByRoom } from "../Chat/UserProviderMerger/UserProviderMerger";
import { usersByRoomStore } from "../Stores/WhoIsHereStore";
import { letters } from "./Letters";
import type { LiveNow, LivePerson, LivePlace } from "./LivePlaces";
import { liveNowStore } from "./LivePlaces";
import type { PlacePerson } from "./OrbitPlaces";

/**
 * The people a list of the home shows, whoever told about them (this world's own list, Orbit's live view, your friends, a
 * search), and what one may do about each: friends and people who share a universe with you can be written to and invited
 * over, anyone else is asked first. Orbit holds that rule (lib/contact.ts there); here it only picks the buttons.
 */
export interface HomePerson {
    uuid: string;
    name: string;
    /** Their chat address, when it may be known. */
    chatId?: string;
    /** Their avatar's layers, the lowest first. */
    woka: string[];
    /** Busy, away or neither, as they set it. */
    availability?: Readable<AvailabilityStatus>;
    /** Their avatar as the world draws it, for someone in this world. */
    picture?: Readable<string | undefined>;
    color?: string;
    online: boolean;
    friend: boolean;
    /** A friend, or someone in a universe with you. Anyone else is in no list but the one of the room you are in. */
    known: boolean;
    /** You may write to them without asking first. */
    reachable: boolean;
    /** You may ask them over. */
    invitable: boolean;
    place?: { url: string; name: string; universe?: string };
}

export interface HomePeople {
    /** Everyone online you may know about, yourself and Bricks left out: friends, then people you may write to. */
    online: HomePerson[];
    /** Your friends who are away, then the members of this world who are. */
    offline: HomePerson[];
}

export interface HomePeopleContext {
    me: string | undefined;
    byRoom: UsersByRoom | undefined;
    live: LiveNow;
    friends: FriendsState;
}

const allowed = (known: boolean) => ({ known, reachable: known, invitable: known });

function fromFriend(friend: Friend): HomePerson {
    const session = friend.presence?.locationHidden ? undefined : friend.presence?.sessions[0];
    return {
        uuid: friend.uuid,
        name: friend.name,
        chatId: friend.chatId || undefined,
        woka: friend.characterTextures.map((texture) => texture.url),
        online: friend.presence?.online ?? false,
        friend: true,
        ...allowed(true),
        place: session
            ? { url: session.playUri, name: session.roomName || session.worldName, universe: session.universeName }
            : undefined,
    };
}

const AVAILABILITY = {
    online: readable(AvailabilityStatus.ONLINE),
    busy: readable(AvailabilityStatus.BUSY),
    away: readable(AvailabilityStatus.AWAY),
};

function fromLive(person: LivePerson, place: LivePlace): HomePerson {
    return {
        uuid: person.uuid,
        name: person.name,
        chatId: person.chatId,
        woka: person.woka,
        availability: AVAILABILITY[person.status],
        online: true,
        friend: person.friend,
        known: person.known,
        reachable: person.reachable,
        invitable: person.invitable,
        place: { url: place.url, name: place.name, universe: place.universe?.name },
    };
}

export function fromSearch(person: PlacePerson, online: HomePerson | undefined): HomePerson {
    return {
        uuid: person.uuid,
        name: person.name,
        online: online !== undefined,
        chatId: person.chatId ?? online?.chatId,
        place: online?.place,
        availability: online?.availability,
        woka: person.woka,
        friend: person.friend,
        known: person.known,
        reachable: person.reachable,
        invitable: person.invitable,
    };
}

/**
 * One entry a person, however many tabs they have open, with what each source knows about them. Without Orbit there is
 * nobody to ask about friends and universes: everyone can be written to, as ever.
 */
export function peopleAround({ me, byRoom, live, friends }: HomePeopleContext): HomePeople {
    const known = new Map<string, HomePerson>();
    const add = (person: HomePerson) => {
        if (person.uuid === "" || person.uuid === me) return;
        const before = known.get(person.uuid);
        if (!before) {
            known.set(person.uuid, person);
            return;
        }
        known.set(person.uuid, {
            ...before,
            chatId: before.chatId ?? person.chatId,
            woka: before.woka.length > 0 ? before.woka : person.woka,
            picture: before.picture ?? person.picture,
            color: before.color ?? person.color,
            availability: before.availability ?? person.availability,
            online: before.online || person.online,
            friend: before.friend || person.friend,
            known: before.known || person.known,
            reachable: before.reachable || person.reachable,
            invitable: before.invitable || person.invitable,
            place: before.place
                ? { ...before.place, universe: before.place.universe ?? person.place?.universe }
                : person.place,
        });
    };

    const ruled = live.known || friends.status !== "signedOut";
    const worldUsers = [...(byRoom?.entries() ?? [])].flatMap(([url, room]) =>
        room.users.filter((user) => !user.isBot).map((user) => ({ user, url, roomName: room.roomName }))
    );
    const said = new Map(live.places.flatMap(({ people }) => people).map((person) => [person.uuid, person]));
    const iBelong = worldUsers.some(({ user }) => user.uuid === me && user.isMember);
    for (const { user, url, roomName } of worldUsers) {
        if (user.uuid === undefined) continue;
        const mine = !ruled || user.sharesUniverse === true || (iBelong && user.isMember === true);
        // Members who are away are listed too, in no room. Strangers among them are nobody's business.
        if (url === undefined && !mine) continue;
        // Orbit's own word comes first: in a very big universe its members ask each other too.
        const { known: together, reachable, invitable } = said.get(user.uuid) ?? allowed(mine);
        // Online with the chats alone, one is in no room either.
        const place = url ? { url, name: roomName ?? "" } : undefined;
        add({ ...fromWorld(user), known: together, reachable, invitable, online: url !== undefined, place });
    }
    for (const place of live.places) for (const person of place.people) add(fromLive(person, place));
    const list = friends.status === "signedOut" ? undefined : friends.list;
    for (const friend of list?.friends ?? []) add(fromFriend(friend));
    // Who you blocked is in no list of the home.
    for (const blocked of list?.blocked ?? []) known.delete(blocked.uuid);

    const rank = (person: HomePerson) => (person.friend ? 0 : person.known ? 1 : 2);
    const all = [...known.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    return {
        online: all.filter((person) => person.online),
        offline: all.filter((person) => !person.online),
    };
}

function fromWorld(user: ChatUser): Omit<HomePerson, "online" | "place" | keyof ReturnType<typeof allowed>> {
    return {
        uuid: user.uuid ?? "",
        name: user.username ?? "",
        chatId: user.chatId || undefined,
        woka: [],
        // Someone who is away has no live picture, only the last one they wore.
        picture: user.storedWoka ?? user.pictureStore,
        color: user.color,
        availability: user.availabilityStatus,
        friend: false,
    };
}

export const homePeopleStore: Readable<HomePeople> = derived(
    [usersByRoomStore, liveNowStore, friendsStore],
    ([$byRoom, $live, $friends]) =>
        peopleAround({
            me: localUserStore.getLocalUser()?.uuid,
            byRoom: $byRoom,
            live: $live,
            friends: $friends,
        })
);

/** The people online whom one knows. A stranger is in no list: one finds them by name, or in the room they are both in. */
export const knownOnlineStore: Readable<HomePerson[]> = derived(homePeopleStore, ({ online }) =>
    online.filter((person) => person.known)
);

/** Who of them has a name with a word that starts so. */
export function peopleNamed({ online, offline }: HomePeople, search: string): HomePerson[] {
    const asked = letters(search.trim());
    if (asked === "") return [];
    return [...online, ...offline].filter(({ name }) => ` ${letters(name)}`.includes(` ${asked}`));
}

/** Who of them is in this room. */
export function peopleIn(people: HomePeople, roomUrl: string | undefined): HomePerson[] {
    if (roomUrl === undefined) return [];
    return people.online.filter((person) => person.place && sameRoom(person.place.url, roomUrl));
}

/** Who is online, by their chat address: what a chat's line and its head say of them. */
export const onlineByChatIdStore: Readable<ReadonlyMap<string, HomePerson>> = derived(
    homePeopleStore,
    ({ online }) =>
        new Map(online.flatMap((person): [string, HomePerson][] => (person.chatId ? [[person.chatId, person]] : [])))
);
