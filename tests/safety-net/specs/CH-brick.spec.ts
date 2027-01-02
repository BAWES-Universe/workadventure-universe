import { expect, press, test, withFrontModule } from "../lib/game";
import { message } from "../lib/ch";

test("CH-107 @local Ask a Brick in chat and read the pretend model's reply", async ({ player }, info) => {
    // This browser context owns the stub. No Matrix account, model endpoint or paid request.
    const question = "What is two plus two?";
    await withFrontModule(
        player,
        "src/front/external-modules/bots/services/BotApiService.ts",
        `({ botApiService }) => {
            botApiService.getRoomId = () => location.href;
            botApiService.guestBrickTakes = async () => ({ files: false, notes: false });
            botApiService.guestBrickReply = async ({ message }) => {
                if (message !== ${JSON.stringify(question)}) throw new Error("Unexpected question");
                return { kind: "reply", text: "Four." };
            };
        }`
    );
    await withFrontModule(
        player,
        "src/front/Chat/Bricks/GuestBrickStore.ts",
        "({ openGuestBrickChat }) => { openGuestBrickChat(); }"
    );
    const input = player.getByTestId("messageInput");
    await input.fill(question);
    await press(player, info, player.getByTestId("sendMessageButton"));
    await expect(input).toHaveText("");
    await expect(message(player, question)).toBeVisible();
    await expect(message(player, "Four.")).toBeVisible();
});
