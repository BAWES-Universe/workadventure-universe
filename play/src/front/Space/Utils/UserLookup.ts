import { gameManager } from "../../Phaser/Game/GameManager";
import type { SpaceInterface, SpaceUserExtended } from "../SpaceInterface";
import { spaceUserIdInMyRoom } from "./SpaceUserIds";

export function lookupUserById(id: number, space: SpaceInterface): SpaceUserExtended | undefined {
    const mine = gameManager.getCurrentGameScene().connection?.getSpaceUserId();
    return mine ? space.getSpaceUserBySpaceUserId(spaceUserIdInMyRoom(mine, id)) : undefined;
}
