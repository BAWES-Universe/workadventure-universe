import { AvailabilityStatus } from "@workadventure/messages";
import type { TranslationFunctions } from "../../i18n/i18n-types";

/** How someone online says they are, in their own words from You: the word, and the dot's class (home.scss) and colour. */
export interface Mood {
    word: string;
    dot: "" | "away" | "back" | "busy";
    color: string;
}

export function moodOf(status: AvailabilityStatus | undefined, LL: TranslationFunctions): Mood {
    const words = LL.actionbar.status;
    switch (status) {
        case AvailabilityStatus.BUSY:
            return { word: words.BUSY(), dot: "away", color: "#e9c74c" };
        case AvailabilityStatus.AWAY:
            return { word: words.AWAY(), dot: "away", color: "#e9c74c" };
        case AvailabilityStatus.BACK_IN_A_MOMENT:
            return { word: words.BACK_IN_A_MOMENT(), dot: "back", color: "#7c9cf5" };
        case AvailabilityStatus.DO_NOT_DISTURB:
            return { word: words.DO_NOT_DISTURB(), dot: "busy", color: "#e96d51" };
        default:
            return { word: LL.home.people.online(), dot: "", color: "#34d399" };
    }
}
