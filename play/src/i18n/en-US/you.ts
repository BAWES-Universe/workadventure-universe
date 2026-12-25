import type { BaseTranslation } from "../i18n-types";

/** Changing your name, avatar or companion from the room, when something did not go through. */
const you: BaseTranslation = {
    retry: "Retry",
    notShown: "Saved, but people here can't see it yet. Tap Continue again.",
    nameFailed:
        "Your name wasn't saved, so you still have the one you had. Check your connection and tap Continue again.",
    companionsDidNotLoad: "The companions didn't load.",
};

export default you;
