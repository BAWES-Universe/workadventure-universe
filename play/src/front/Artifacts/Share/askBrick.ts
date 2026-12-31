/** "Ask Brick to fix it": opens the maker's chat with their Brick with the reason filled in. Only the maker sends it. */
export async function askBrick(brickId: string, words: string): Promise<void> {
    const [{ openBrickChat }, { composerWordsStore }] = await Promise.all([
        import("../../Chat/Bricks/BrickChat"),
        import("../../Chat/Stores/ComposerWordsStore"),
    ]);
    const room = await openBrickChat(brickId);
    if (room) composerWordsStore.set({ roomId: room.id, words });
}
