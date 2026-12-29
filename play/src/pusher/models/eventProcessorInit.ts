import { hasPermission, Permission, permissionsFrom } from "@workadventure/shared-utils/src/Permissions/permissions";
import { EventProcessor } from "./EventProcessor";

export const eventProcessor = new EventProcessor();

const canModerateCalls = (sender: { permissions?: string; tags: string[] }) =>
    hasPermission(permissionsFrom(sender.permissions, sender.tags), Permission.MODERATE_CALLS);

eventProcessor.registerPublicEventProcessor("muteAudioForEverybody", (event, sender) => {
    if (!sender || !canModerateCalls(sender)) {
        throw new Error("Needs the Moderate calls permission to mute everyone");
    }
    return event;
});

eventProcessor.registerPublicEventProcessor("muteVideoForEverybody", (event, sender) => {
    if (!sender || !canModerateCalls(sender)) {
        throw new Error("Needs the Moderate calls permission to mute everyone");
    }
    return event;
});

eventProcessor.registerPrivateEventProcessor("muteAudio", (event, sender, receiver) => {
    if (event.$case !== "muteAudio") {
        // FIXME: improve the typing of the method to avoid this
        throw new Error("Invalid event type");
    }

    if (!sender) {
        throw new Error("Sender not found");
    }

    // Only someone who moderates calls can impose a mute. For anybody else it is a request the other person can
    // refuse, whatever the sender's browser put in the message.
    event.muteAudio.force = canModerateCalls(sender);

    return event;
});

eventProcessor.registerPrivateEventProcessor("muteVideo", (event, sender, receiver) => {
    if (event.$case !== "muteVideo") {
        // FIXME: improve the typing of the method to avoid this
        throw new Error("Invalid event type");
    }

    if (!sender) {
        throw new Error("Sender not found");
    }

    event.muteVideo.force = canModerateCalls(sender);

    return event;
});

eventProcessor.registerPrivateEventProcessor("kickOffUser", (event, sender) => {
    if (!sender || !canModerateCalls(sender)) {
        throw new Error("Needs the Moderate calls permission to kick someone off a call");
    }
    return event;
});

eventProcessor.registerPrivateEventProcessor("lowerHand", (event, sender) => {
    if (!sender || !canModerateCalls(sender)) {
        throw new Error("Needs the Moderate calls permission to lower someone else's hand");
    }
    return event;
});

eventProcessor.registerPublicEventProcessor("lowerAllHands", (event, sender) => {
    if (!sender || !canModerateCalls(sender)) {
        throw new Error("Needs the Moderate calls permission to lower all hands");
    }
    return event;
});

// On a podium, the people streaming (the speakers) and those who moderate calls can bring someone from the audience on
// stage, and send them back.
const canBringOnStage = (sender: { megaphoneState: boolean; permissions?: string; tags: string[] }) =>
    sender.megaphoneState || canModerateCalls(sender);

eventProcessor.registerPrivateEventProcessor("inviteToSpeak", (event, sender) => {
    if (!canBringOnStage(sender)) {
        throw new Error("Needs to be speaking or to have the Moderate calls permission to invite someone to speak");
    }
    return event;
});

eventProcessor.registerPrivateEventProcessor("moveToAudience", (event, sender) => {
    if (!canBringOnStage(sender)) {
        throw new Error(
            "Needs to be speaking or to have the Moderate calls permission to move someone to the audience"
        );
    }
    return event;
});

// A reply limit card (#1159) is the game speaking for a bot: only a bot may send one, and only about itself.
eventProcessor.registerPrivateEventProcessor("botReplyLimit", (event, sender) => {
    if (event.$case !== "botReplyLimit") {
        throw new Error("Invalid event type");
    }
    const uuid = sender?.uuid ?? "";
    if (!sender || !(sender.tags.includes("bot") || uuid.startsWith("bot-"))) {
        throw new Error("Only a bot can send a reply limit card");
    }
    if (uuid.startsWith("bot-") && event.botReplyLimit.botId !== uuid.slice("bot-".length)) {
        throw new Error("A bot can only send its own reply limit card");
    }
    return event;
});

// What a voice bot hears a person say (#1664) is for that person only: only a bot may send it, and only about itself.
eventProcessor.registerPrivateEventProcessor("botVoiceDraft", (event, sender) => {
    if (event.$case !== "botVoiceDraft") {
        throw new Error("Invalid event type");
    }
    const uuid = sender?.uuid ?? "";
    if (!sender || !(sender.tags.includes("bot") || uuid.startsWith("bot-"))) {
        throw new Error("Only a bot can send what it hears");
    }
    if (uuid.startsWith("bot-") && event.botVoiceDraft.botId !== uuid.slice("bot-".length)) {
        throw new Error("A bot can only send what it hears itself");
    }
    return event;
});

// Where a voice bot's audio with one person stands (#1666) is for that person only: only a bot may send it, and only
// about itself.
eventProcessor.registerPrivateEventProcessor("botVoiceStatus", (event, sender) => {
    if (event.$case !== "botVoiceStatus") {
        throw new Error("Invalid event type");
    }
    const uuid = sender?.uuid ?? "";
    if (!sender || !(sender.tags.includes("bot") || uuid.startsWith("bot-"))) {
        throw new Error("Only a bot can send its voice status");
    }
    if (uuid.startsWith("bot-") && event.botVoiceStatus.botId !== uuid.slice("bot-".length)) {
        throw new Error("A bot can only send its own voice status");
    }
    return event;
});

// A bot's typing dots shown to one person alone (it is answering something private to them): only a bot may send them,
// and who is typing is what the server knows of the sender, never what the message says.
eventProcessor.registerPrivateEventProcessor("spaceIsTyping", (event, sender) => {
    if (event.$case !== "spaceIsTyping") {
        throw new Error("Invalid event type");
    }
    const uuid = sender?.uuid ?? "";
    if (!sender || !(sender.tags.includes("bot") || uuid.startsWith("bot-"))) {
        throw new Error("Only a bot can show its typing to one person");
    }
    return {
        $case: "spaceIsTyping",
        spaceIsTyping: {
            isTyping: event.spaceIsTyping.isTyping,
            characterTextures: sender.characterTextures,
            name: sender.name,
        },
    };
});

// A voice bot telling one person it stopped listening to them without its name (#1670): only a bot may send it, and
// only about itself.
eventProcessor.registerPrivateEventProcessor("botVoiceDone", (event, sender) => {
    if (event.$case !== "botVoiceDone") {
        throw new Error("Invalid event type");
    }
    const uuid = sender?.uuid ?? "";
    if (!sender || !(sender.tags.includes("bot") || uuid.startsWith("bot-"))) {
        throw new Error("Only a bot can send its voice done notice");
    }
    if (uuid.startsWith("bot-") && event.botVoiceDone.botId !== uuid.slice("bot-".length)) {
        throw new Error("A bot can only send its own voice done notice");
    }
    return event;
});

// How a person wants to talk with bots (#1666) goes to a bot and to nobody else.
eventProcessor.registerPrivateEventProcessor("voiceModeChoice", (event, _sender, receiver) => {
    if (event.$case !== "voiceModeChoice") {
        throw new Error("Invalid event type");
    }
    const uuid = receiver?.uuid ?? "";
    if (!receiver || !(receiver.tags.includes("bot") || uuid.startsWith("bot-"))) {
        throw new Error("A voice mode can only be sent to a bot");
    }
    return event;
});

// What a person said while holding a bot's voice button goes to that bot and to nobody else: it is their voice.
eventProcessor.registerPrivateEventProcessor("voiceHeld", (event, _sender, receiver) => {
    if (event.$case !== "voiceHeld") {
        throw new Error("Invalid event type");
    }
    const uuid = receiver?.uuid ?? "";
    if (!receiver || !(receiver.tags.includes("bot") || uuid.startsWith("bot-"))) {
        throw new Error("Held words can only be sent to a bot");
    }
    return event;
});

// The card a bot shows one person in nearby chat (#1658), or a reply only that person needs: only a bot may send it, and
// only about itself.
eventProcessor.registerPrivateEventProcessor("botAsk", (event, sender) => {
    if (event.$case !== "botAsk") {
        throw new Error("Invalid event type");
    }
    const uuid = sender?.uuid ?? "";
    if (!sender || !(sender.tags.includes("bot") || uuid.startsWith("bot-"))) {
        throw new Error("Only a bot can send a card");
    }
    if (uuid.startsWith("bot-") && event.botAsk.botId !== uuid.slice("bot-".length)) {
        throw new Error("A bot can only send its own card");
    }
    return event;
});

// A tap on a bot's card goes to that bot and to nobody else (#1658).
eventProcessor.registerPrivateEventProcessor("botAskAnswer", (event, _sender, receiver) => {
    if (event.$case !== "botAskAnswer") {
        throw new Error("Invalid event type");
    }
    const uuid = receiver?.uuid ?? "";
    if (!receiver || !(receiver.tags.includes("bot") || uuid.startsWith("bot-"))) {
        throw new Error("A tap on a card can only be sent to a bot");
    }
    return event;
});

// Who is beside a person on a call, as their game sees it, goes from that person to their bot and to nobody else.
eventProcessor.registerPrivateEventProcessor("callerBeside", (event, sender, receiver) => {
    if (event.$case !== "callerBeside") {
        throw new Error("Invalid event type");
    }
    if (!sender || sender.tags.includes("bot") || (sender.uuid ?? "").startsWith("bot-")) {
        throw new Error("Only a person can say who is beside them");
    }
    const uuid = receiver?.uuid ?? "";
    if (!receiver || !(receiver.tags.includes("bot") || uuid.startsWith("bot-"))) {
        throw new Error("Who is beside a caller can only be sent to a bot");
    }
    return event;
});
