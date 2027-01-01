import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import { replyLimitTime, type BotReplyLimit } from "../../../Bots/BotReplyLimit";
import BotReplyLimitCard from "../BotReplyLimitCard.svelte";

vi.mock("../../../Utils", () => ({ sendLogin: vi.fn() }));
vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: { askBotMaker: vi.fn() },
}));
vi.mock("../../../../external-modules/bots/index", () => ({ openBotPage: vi.fn() }));

const resetsAt = "2027-01-01T16:30:00.000Z";
const card: BotReplyLimit = { limit: "universe-ai", resetsAt, who: "member", botId: "b1", botName: "Brick" };

describe("the reply time shown on a private card", () => {
    const target = document.createElement("div");
    let shown: BotReplyLimitCard;

    afterEach(() => {
        shown?.$destroy();
        target.replaceChildren();
    });

    it.each(["en-US", "ar-SA"] as const)("omits the time and keeps the same actions in %s", async (language) => {
        loadLocale(language);
        setLocale(language);
        const time = replyLimitTime(resetsAt, language);
        const title = () => target.querySelector(".reply-limit-title")?.textContent?.trim();
        const unavailable =
            language === "en-US" ? "No Universe AI replies available" : "لا توجد ردود متاحة من Universe AI";
        shown = new BotReplyLimitCard({ target, props: { replyLimit: { ...card, noTime: true } } });
        await tick();
        expect(title()).toBe(unavailable);
        expect(target.textContent).not.toContain(time);
        expect(target.textContent).toContain(language === "en-US" ? "keep answering" : "يستمر");
        expect(target.querySelector("button")?.dataset.testid).toBe("botReplyLimitAsk");

        shown.$set({ replyLimit: { ...card, who: "maker", noTime: true } });
        await tick();
        expect(title()).toBe(unavailable);
        expect(target.textContent).not.toContain(time);
        expect(target.textContent).toContain(language === "en-US" ? "Run Brick" : "شغّل Brick");
        expect(target.querySelector("button")?.dataset.testid).toBe("botReplyLimitKey");

        shown.$set({ replyLimit: card });
        await tick();
        expect(title()).toBe(
            language === "en-US" ? "You've used your Universe AI replies for now" : "استخدمت كل ردود Universe AI حاليًا"
        );
        expect(target.textContent).toContain(time);
    });
});
