import { afterEach, describe, expect, it } from "vitest";
import { guideCardPlace } from "../../../src/front/Components/Guide/guideCardPlace";

const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height } as DOMRect);

function box(at: DOMRect, testId?: string) {
    const element = document.createElement("div");
    if (testId) element.dataset.testid = testId;
    element.getBoundingClientRect = () => at;
    document.body.appendChild(element);
    return element;
}

/** A card 440px wide, 14px down a game 1000px wide. */
function holder() {
    const area = box(rect(0, 0, 1000, 800));
    const element = box(rect(12, 14, 976, 70));
    element.appendChild(box(rect(280, 14, 440, 70)));
    Object.defineProperty(element, "offsetParent", { value: area });
    Object.defineProperty(element, "offsetTop", { value: 14 });
    return element;
}

describe("where the guide card goes (game #2406)", () => {
    afterEach(() => (document.body.innerHTML = ""));

    it("stays put with nothing in the way", () => {
        expect(guideCardPlace(holder())).toEqual({ below: 0, beside: 0 });
    });

    it("sits under a warning at the top", () => {
        const card = holder();
        box(rect(280, 12, 440, 60), "warning-toast");
        expect(guideCardPlace(card)).toEqual({ below: 66, beside: 0 });
    });

    it("leaves a person card at the right its place", () => {
        const card = holder();
        box(rect(604, 0, 384, 500), "person-card");
        expect(guideCardPlace(card)).toEqual({ below: 0, beside: 392 });
    });
});
