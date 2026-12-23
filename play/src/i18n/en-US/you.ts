import type { BaseTranslation } from "../i18n-types";

/** The "You in this room" panel: your name, avatar and companion, changed without leaving the room. */
const you: BaseTranslation = {
    title: "You in this room",
    close: "Close",
    save: "Save",
    saving: "Saving…",
    retry: "Retry",
    tabs: {
        name: "Name",
        avatar: "Avatar",
        companion: "Companion",
    },
    name: {
        question: "What should people call you?",
        hint: "Everyone in the room sees this above your avatar.",
        failed: "Your name wasn't saved, so you still have the one you had. Check your connection and tap Save again.",
        empty: "Type a name",
        tooLong: "Name is too long",
        notValid: "Incorrect name format",
    },
    avatar: {
        surprise: "Surprise me",
        build: "Build your own",
        readyMade: "Ready-made",
        rotate: "Turn around",
        choose: "Choose your avatar",
        recent: "Worn lately, allowed here",
        now: "Now",
        yours: "Your avatar",
        collections: "Collections",
        parts: {
            body: "Body",
            eyes: "Eyes",
            hair: "Hair",
            clothes: "Clothes",
            hat: "Hat",
            accessory: "Accessory",
        },
        loadError: "The avatars didn't load.",
        failed: "Your avatar wasn't saved, so you're still wearing the one you had. Check your connection and tap Save again.",
        notAllowed: "This avatar isn't available here. Pick another one.",
    },
    companion: {
        question: "Who comes along?",
        hint: "Follows you everywhere you walk.",
        none: "None",
        loadError: "The companions didn't load.",
        failed: "Your companion wasn't saved, so you still have the one you had. Check your connection and tap Save again.",
        notAllowed: "This companion isn't available here. Pick another one.",
    },
    notShown: "Saved, but people here can't see it yet. Tap Save again.",
};

export default you;
