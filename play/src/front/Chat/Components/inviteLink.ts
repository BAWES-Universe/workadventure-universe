import { gameManager } from "../../Phaser/Game/GameManager";

export interface InviteLinkOptions {
    /** The entry point they arrive at; empty for the room's own. */
    entryPoint: string;
    /** They arrive beside the player, where the player stands now. */
    nextToMe: boolean;
}

/** The link that brings someone to the room on screen. */
export function inviteLink({ entryPoint, nextToMe }: InviteLinkOptions): string {
    const hash: string[] = [];
    if (entryPoint) hash.push(entryPoint);
    const player = nextToMe ? gameManager.tryGetCurrentGameScene()?.CurrentPlayer : undefined;
    if (player) hash.push(`moveTo=${Math.floor(player.x)},${Math.floor(player.y)}`);
    const room = `${location.origin}${location.pathname}`;
    return hash.length > 0 ? `${room}#${hash.join("&")}` : room;
}
