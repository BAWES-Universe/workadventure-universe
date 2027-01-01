import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import { readNearbyBotAsk } from "../../../Bots/BotAsk";
import BotAskCard from "../BotAskCard.svelte";

const now = 1000;
const options = [
    { id: "approve", label: "Allow" },
    { id: "decline", label: "Don't allow" },
];
const target = document.createElement("div");
let card: BotAskCard | undefined;

function render(over: Record<string, unknown>, locale: "en-US" | "ar-SA" = "ar-SA") {
    loadLocale(locale);
    setLocale(locale);
    const ask = readNearbyBotAsk(
        JSON.stringify({
            v: 1,
            kind: "approval",
            id: "a1",
            revision: 1,
            title: "Order history",
            lines: [],
            options,
            expiresAt: now + 600000,
            now,
            ...over,
        }),
        now
    );
    if (!ask) throw new Error("Card could not be read");
    const onTap = vi.fn(() => Promise.resolve(true));
    card = new BotAskCard({ target, props: { ask, botName: "Brick", now, onTap } });
    return { ask, onTap };
}

afterEach(() => {
    card?.$destroy();
    target.replaceChildren();
    loadLocale("en-US");
    setLocale("en-US");
});

describe("App approvals in the reader's language", () => {
    it("translates the generic pair without changing the decision or the original card", async () => {
        const { ask, onTap } = render({});
        const buttons = [...target.querySelectorAll<HTMLButtonElement>('[data-testid="botAskOption"]')];
        expect(buttons.map((button) => button.textContent?.trim())).toEqual(["السماح", "عدم السماح"]);
        buttons[1].click();
        await tick();
        expect(onTap).toHaveBeenCalledWith(ask, { action: "decide", option: "decline" });
        expect(ask.options).toEqual(options);
    });

    it("keeps a named scope in the extra choice", () => {
        render({
            options: [...options, { id: "approveAndRemember", label: "Allow, and allow more with WEB in this chat" }],
        });
        expect(target.querySelector('[data-option="approveAndRemember"]')?.textContent).toContain(
            "اسمح بهذا وبالمزيد مع WEB في هذه المحادثة"
        );
    });

    it("keeps custom words when only one label is the same", () => {
        render({ options: [options[0], { id: "decline", label: "Skip this" }] });
        expect(target.querySelector('[data-option="approve"]')?.textContent?.trim()).toBe("Allow");
        expect(target.querySelector('[data-option="decline"]')?.textContent?.trim()).toBe("Skip this");
    });

    it.each([
        ["worked", "It worked.", "نجحت العملية."],
        ["failed", "It didn't work.", "لم تنجح العملية."],
        ["notSent", "It didn't work, so nothing was done.", "لم تنجح العملية، لذلك لم يُنفَّذ شيء."],
        [
            "ownChat",
            "It worked. Ask Brick in your own chat to read the answer.",
            "نجحت العملية. اطلب من Brick قراءة الإجابة في محادثتك الخاصة معه.",
        ],
    ])("translates a complete marked %s outcome and the picked option", (resultKind, result, expected) => {
        render({ answer: { option: "approve", resultKind, result } });
        expect(target.querySelector(".ask-result")?.textContent?.trim()).toBe(expected);
        expect(target.querySelector(".ask-done")?.textContent).toContain("اخترت «السماح»");
    });

    it.each([
        [undefined, "It worked."],
        ["other", "It worked."],
        ["worked", "It worked. The file is ready."],
        ["notSent", "It didn't work."],
        ["ownChat", "It worked. Ask Someone in your own chat to read the answer."],
    ])("leaves unmarked or mismatched App results intact (%s, %s)", (resultKind, result) => {
        render({ answer: { option: "approve", resultKind, result } });
        expect(target.querySelector(".ask-result")?.textContent?.trim()).toBe(result);
    });

    it("keeps English wording", () => {
        render({ answer: { option: "approve", resultKind: "failed", result: "It didn't work." } }, "en-US");
        expect(target.querySelector(".ask-done")?.textContent).toContain("You picked Allow");
        expect(target.querySelector(".ask-result")?.textContent?.trim()).toBe("It didn't work.");
    });
});
