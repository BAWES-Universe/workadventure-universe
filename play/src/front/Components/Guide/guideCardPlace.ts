/**
 * Where the guide card goes so that it covers no warning and no person card and none covers it: how much further down
 * (under a warning at the top), and how much room to leave at the right (a person card there, on a computer).
 */
const GAP = 8;
const HEIGHT_BEFORE_DRAWN = 70;
/** The narrowest the card gets beside a person card before it stays where it is (a phone, where that card is below). */
const MIN_WIDTH = 300;

export function guideCardPlace(holder: HTMLElement): { below: number; beside: number } {
    const card = holder.firstElementChild;
    const area = holder.offsetParent?.getBoundingClientRect();
    if (!card || !area) return { below: 0, beside: 0 };
    const now = holder.getBoundingClientRect();
    // Where it would be with nothing in the way: measured back from where it is now
    const base = holder.offsetTop - (parseFloat(getComputedStyle(holder).getPropertyValue("--below")) || 0);
    const height = card.getBoundingClientRect().height || HEIGHT_BEFORE_DRAWN;
    let top = area.top + base;
    for (const warning of document.querySelectorAll('[data-testid="warning-toast"], .warningMain > div')) {
        const rect = warning.getBoundingClientRect();
        if (rect.height > 0 && rect.top < top + height + GAP && rect.bottom > top) top = rect.bottom + GAP;
    }
    let beside = 0;
    const person = document.querySelector('[data-testid="person-card"]')?.getBoundingClientRect();
    if (person && person.height > 0 && person.top < top + height && person.bottom > top) {
        const room = area.right - person.left + GAP - 12;
        if (now.width + (parseFloat(getComputedStyle(holder).marginRight) || 0) - room >= MIN_WIDTH) beside = room;
    }
    return { below: Math.max(0, Math.round(top - area.top - base)), beside: Math.max(0, Math.round(beside)) };
}
