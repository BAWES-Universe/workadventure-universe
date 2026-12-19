import { isBrickLook, type BrickLook } from "../../../Chat/Bricks/Brick";

/**
 * The look a tile animates (Living Bricks), or undefined when it keeps today's picture. Only a bot wearing exactly one
 * of the twelve Brick looks does. A Brick wearing a Woka outfit (more layers, or an outfit's id), an unknown look and every
 * person keep the picture they have. Never decided from the name, the colour or the pixels.
 */
export function nativeBrickLook(
    uuid: string | undefined,
    textures: ReadonlyArray<{ id: string }> | undefined
): BrickLook | undefined {
    if (!uuid?.startsWith("bot-") || textures?.length !== 1) return undefined;
    const id = textures[0].id;
    return isBrickLook(id) ? id : undefined;
}
