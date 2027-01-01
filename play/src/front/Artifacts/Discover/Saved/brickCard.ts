/**
 * Someone else's Brick, tapped on their page: its normal card, the one a tap on it on the map opens. A Brick joins a map
 * as "bot-" and its id; one that is not on this map gets the card with its name. The game is loaded only here.
 */
export async function showBrickCardOf(brick: { id: string; name: string }): Promise<void> {
    const [{ gameManager }, { wokaMenuStore }] = await Promise.all([
        import("../../../Phaser/Game/GameManager"),
        import("../../../Stores/WokaMenuStore"),
    ]);
    const uuid = "bot-" + brick.id;
    const scene = gameManager.tryGetCurrentGameScene();
    if (!scene) return;
    const userId = scene.getRemotePlayersRepository().getPlayerByUuid(uuid)?.userId;
    const here = userId === undefined ? undefined : scene.MapPlayersByKey.get(userId);
    if (here) here.showCard();
    else wokaMenuStore.initialize(brick.name, -1, uuid, undefined, false);
}
