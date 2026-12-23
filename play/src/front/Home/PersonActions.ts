import { get } from "svelte/store";
import LL from "../../i18n/i18n-svelte";
import { friendErrorText } from "../Chat/Components/UserList/FriendActions";
import { goToPersonRoom, walkToPerson } from "../Chat/Components/UserList/PersonNavigation";
import { sameRoom } from "../Chat/Components/Room/DirectChat/PartnerNowIn";
import type { FriendAction } from "../Chat/Stores/FriendsStore";
import { friendsStore } from "../Chat/Stores/FriendsStore";
import { ringStore } from "../Chat/Stores/RingStore";
import { openDirectChatRoom } from "../Chat/Utils";
import { askForNotifications } from "../Notification/Push/NotificationAsk";
import { whoIsHereStore } from "../Stores/WhoIsHereStore";
import { mayWriteTo } from "./Contact";
import { goToRoom, walkInHere } from "./HomeRooms";
import { closeHomeSheet, homeSheetStore } from "./HomeSheets";
import { homeToastStore } from "./HomeToast";
import { lookingInStore } from "./LookIn";
import type { HomePerson } from "./People";

/** What the buttons on someone do, in every list of the home and on their card. */

const words = () => get(LL).home;

/** The chat with someone you may write to. Anyone else is asked first. */
export async function writeTo(person: HomePerson): Promise<void> {
    try {
        if (!(await mayWriteTo(person))) {
            homeSheetStore.open({ kind: "ask", person: { ...person, reachable: false } });
        } else if (!person.chatId) {
            homeToastStore.show(words().people.noChat({ name: person.name }));
        } else {
            closeHomeSheet();
            await openDirectChatRoom(person.chatId);
        }
    } catch (error) {
        console.error("Could not open the chat", error);
    }
}

/** Asks them over to where you are. Someone who only looks in is nowhere yet. */
export function inviteOver(person: HomePerson): void {
    if (get(lookingInStore)) {
        homeToastStore.show(words().people.walkInFirst({ name: person.name }), {
            label: words().place.walkIn(),
            run: walkInHere,
        });
        return;
    }
    ringStore
        .ring(person.uuid, person.name)
        .then((asked) => {
            // Why not is said by the invite itself (RingOverlay.svelte).
            if (asked) homeToastStore.show(words().people.askedOver({ name: person.name }));
        })
        .catch((error: unknown) => console.error("Could not invite", error));
}

export function isHere(person: HomePerson): boolean {
    return sameRoom(person.place?.url, get(whoIsHereStore).roomUrl);
}

/** To the room they are in, and there to them. */
export function goTo(person: HomePerson): void {
    if (!person.place) return;
    closeHomeSheet();
    if (get(lookingInStore)) {
        goToRoom(person.place.url, true, person.place.name);
        return;
    }
    const target = { uuid: person.uuid, playUri: person.place.url };
    if (isHere(person)) walkToPerson(target);
    else goToPersonRoom(target);
}

/** Tells the server, and says so when it did not work. */
export async function actOnFriend(person: Pick<HomePerson, "uuid" | "name">, action: FriendAction): Promise<boolean> {
    try {
        const answer = await friendsStore.act(person.uuid, action);
        if (!answer.error) return true;
        homeToastStore.show(friendErrorText(answer.error, person.name));
    } catch (error) {
        console.error("Could not change this friendship", action, error);
        homeToastStore.show(friendErrorText(error instanceof Error ? error.message : "", person.name));
    }
    return false;
}

/** They asked to be friends, and now you are. */
export async function acceptFriend(person: HomePerson): Promise<void> {
    if (await actOnFriend(person, "accept")) {
        homeToastStore.show(words().requests.friends({ name: person.name }));
    }
}

export async function unblockPerson(person: HomePerson): Promise<void> {
    await unblockNamed(person.uuid, person.name);
}

/** Someone you blocked is only a name in your list of them. */
export async function unblockNamed(uuid: string, name: string): Promise<void> {
    if (await actOnFriend({ uuid, name }, "unblock")) homeToastStore.show(words().people.unblocked({ name }));
}

export async function addFriend(person: HomePerson): Promise<void> {
    if (!(await actOnFriend(person, "request"))) return;
    homeToastStore.show(words().people.getsRequest({ name: person.name }));
    // The answer comes later: a notification of it helps.
    askForNotifications({ kind: "friendRequest", name: person.name });
}
