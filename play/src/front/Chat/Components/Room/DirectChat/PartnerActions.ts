import { get } from "svelte/store";
import { gameManager } from "../../../../Phaser/Game/GameManager";
import { analyticsClient } from "../../../../Administration/AnalyticsClient";
import { blackListManager } from "../../../../WebRtc/BlackListManager";
import { showReportScreenStore } from "../../../../Stores/ShowReportScreenStore";
import { canOpenOrbit, openOrbitProfile, openOrbitProfileByChatId } from "../../../../external-modules/admin-api/index";
import { goToPersonRoom, locatePerson, walkToPerson } from "../../UserList/PersonNavigation";
import { friendMenuAction } from "../../UserList/FriendMenuAction";
import { invitationReaches } from "../../UserList/InvitationReach";
import type { FriendMenuAction } from "../../UserList/FriendMenuAction";
import { ringStore } from "../../../Stores/RingStore";
import type { Relationship } from "../../../Stores/FriendsStore";
import { relationshipsStore } from "../../../Stores/FriendsStore";
import { forgetPerson } from "../../../Stores/ProfileMemory";
import type { TranslationFunctions } from "../../../../../i18n/i18n-types";
import type { DirectPartner } from "./DirectPartnerStore";

function personOf(partner: DirectPartner) {
    const user = partner.user;
    return {
        spaceUserId: user?.spaceUserId,
        uuid: user?.uuid,
        playUri: user?.playUri,
        pictureStore: user?.pictureStore,
    };
}

/** Walk to them on your map, or travel to their map and walk to them there. */
export function walkToPartner(partner: DirectPartner): void {
    if (!partner.actions.walkTo) return;
    analyticsClient.goToUser();
    if (partner.user?.playUri === gameManager.tryGetCurrentGameScene()?.roomUrl) {
        walkToPerson(personOf(partner));
    } else {
        goToPersonRoom(personOf(partner));
    }
}

export function locatePartner(partner: DirectPartner, name: string): void {
    if (!partner.actions.locate) return;
    analyticsClient.openWokaMenu();
    locatePerson(personOf(partner), name);
}

/**
 * A bot's chat account is @bot_<id>:<domain>, so a bot (a Brick, the person's own or someone else's) is known even when
 * it isn't standing on the map right now: `isBot` alone is only set while it does.
 */
export function isBotPartner(partner: DirectPartner): boolean {
    return partner.isBot || partner.chatId?.startsWith("@bot_") === true;
}

/**
 * Their profile in Orbit: for anyone with an account you can reach, never a bot, online or not. Orbit finds the
 * account itself from their account id (when they're here) or their Matrix id (when they're away).
 */
export function canOpenPartnerProfile(partner: DirectPartner): boolean {
    return (
        !isBotPartner(partner) && (partner.user?.uuid !== undefined || partner.chatId !== undefined) && canOpenOrbit()
    );
}

export function openPartnerProfile(partner: DirectPartner): void {
    if (isBotPartner(partner)) return;
    const uuid = partner.user?.uuid;
    if (uuid) openOrbitProfile(uuid);
    else if (partner.chatId) openOrbitProfileByChatId(partner.chatId);
}

/** Reporting goes through the game's report screen, which needs their account id (known even when they're away). */
export function canReportPartner(partner: DirectPartner): boolean {
    return !isBotPartner(partner) && partner.uuid !== undefined;
}

export function reportPartner(partner: DirectPartner, name: string): void {
    const uuid = partner.uuid;
    if (uuid) showReportScreenStore.set({ userUuid: uuid, userName: name });
}

/**
 * Invite works for friends and members of a universe you share, anywhere in Universe, so it only shows while they're
 * online: in Universe or on chat. Never for a bot or someone you blocked, in chat or in the game (the meeting's
 * Moderation menu).
 */
export function canInvitePartner(partner: DirectPartner, invitesEnabled: boolean): boolean {
    return (
        invitesEnabled &&
        !isBotPartner(partner) &&
        !partner.isBlocked &&
        !partner.isGameBlocked &&
        partner.uuid !== undefined &&
        partner.place.kind !== "offline" &&
        (!partner.user || invitationReaches(partner.user, get(relationshipsStore)))
    );
}

export function invitePartner(partner: DirectPartner, name: string): void {
    if (!partner.uuid || partner.isGameBlocked || blackListManager.isBlackListed(partner.uuid)) return;
    ringStore.ring(partner.uuid, name).catch((error) => console.error(error));
}

/** Add friend, or what comes next with them (cancel, accept, remove), when friends work here and they have an account. */
export function partnerFriendAction(
    partner: DirectPartner,
    name: string,
    friendsEnabled: boolean,
    relationships: ReadonlyMap<string, Relationship>,
    ll: TranslationFunctions
): FriendMenuAction | undefined {
    if (!friendsEnabled || isBotPartner(partner) || !partner.uuid || !partner.chatId) return undefined;
    return friendMenuAction(relationships.get(partner.uuid) ?? "none", partner.uuid, name, ll);
}

/**
 * Block hides a person's messages, voice and video without telling them. A Brick only speaks when it is written to or for
 * a job it was given, so Block would leave it working where the person can't see it: its controls are Mute, Turn off and
 * End visit instead. Never for a Brick, standing on the map or not.
 */
export function canBlockPartner(partner: DirectPartner): boolean {
    return !isBotPartner(partner) && partner.chatId !== undefined;
}

/**
 * Block or unblock: saved in your chat account (their messages are hidden on every device), and their voice, video
 * and nearby messages are hidden in the game too while they're around.
 */
export async function setPartnerBlocked(partner: DirectPartner, blocked: boolean): Promise<void> {
    if (!partner.chatId) return;
    await gameManager.chatConnection.setUserIgnored(partner.chatId, blocked);
    const uuid = partner.user?.uuid;
    if (!uuid) return;
    // What their profile showed is asked again next time, as you now stand with them.
    forgetPerson(uuid);
    if (blocked) blackListManager.blackList(uuid);
    else blackListManager.cancelBlackList(uuid);
}
