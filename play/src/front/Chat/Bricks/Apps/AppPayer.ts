import type { TranslationFunctions } from "../../../../i18n/i18n-types";

/** Shared by the card, the connection sheet and the App page. A missing payer stays unknown. */
export function appPayer(ll: TranslationFunctions, name: string, source: string, keyed?: boolean): string {
    const text = ll.chat.brick.appCard;
    switch (source) {
        case "link":
        case "direct":
        case "github":
        case "listed":
            return text.ownPayer({ name });
        case "ready_made":
            return keyed === undefined ? text.unknownPayer() : keyed ? text.keyedPayer() : text.quickPayer();
        case "instant":
            return text.instantPayer();
        default:
            return text.unknownPayer();
    }
}
