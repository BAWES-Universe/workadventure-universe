import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable } from "svelte/store";

vi.mock("../../../VoiceNote/AudioShape", () => ({ readAudioShape: () => Promise.resolve(undefined) }));
vi.mock("../MessageActions/availableActions", () => ({ saveMessageFiles: vi.fn() }));
vi.mock("../Message/openSongInPlayer", () => ({ openSongInPlayer: vi.fn() }));
vi.mock("../../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    const voiceNote = new Proxy({}, { get: () => () => "label" });
    const audioFile = {
        from: ({ name }: { name: string }) => `Audio from ${name}`,
        untitled: () => "Audio",
        download: () => "Download",
        loading: () => "Loading…",
        cantPlay: () => "Can't play this file here. Download it instead.",
        cantLoad: () => "Couldn't load this file. Reopen the chat to try again.",
        openInPlayer: () => "Open in player",
    };
    const file = { gone: () => "This file is gone" };
    return { locale: readable("en-US"), default: readable({ chat: { voiceNote, audioFile, file } }) };
});

import type { ChatMessage, ChatMessageContent } from "../../../Connection/ChatConnection";
import MessageAudioFile from "../Message/MessageAudioFile.svelte";
import { MESSAGE_SENDER_CONTEXT } from "../Message/messageSenderContext";
import { saveMessageFiles } from "../MessageActions/availableActions";
import { openSongInPlayer } from "../Message/openSongInPlayer";
import { sharedItemsOf } from "../Details/SharedItems";

function content(partial: Partial<ChatMessageContent>): ChatMessageContent {
    return { body: "", url: undefined, urls: undefined, filename: undefined, fileNames: undefined, ...partial };
}

describe("an audio file whose shape could not be read", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void } | undefined;

    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
        // jsdom does not play media.
        HTMLMediaElement.prototype.pause = vi.fn();
    });

    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    const visibleText = () => (target.textContent ?? "").replace(/\s+/g, " ").trim();

    async function show(duration: number) {
        shown = new MessageAudioFile({
            target,
            props: { content: readable(content({ url: "https://example.test/song.m4a", filename: "song.m4a" })) },
        });
        await tick();
        const audio = target.querySelector("audio") as HTMLAudioElement;
        Object.defineProperty(audio, "duration", { configurable: true, value: duration });
        audio.dispatchEvent(new Event("durationchange"));
        await tick();
    }

    it("takes its length from the player", async () => {
        await show(95);

        expect(visibleText()).toContain("1:35");
    });

    it("ignores a length the player cannot tell yet", async () => {
        await show(Infinity);

        expect(visibleText()).toContain("0:00");
    });

    it("shows the speed chip before it plays, and the time as played / length while it plays", async () => {
        await show(14);
        expect(target.querySelector(".voice-speed")?.textContent?.trim()).toBe("1×");
        expect(visibleText()).toContain("0:14");

        const audio = target.querySelector("audio") as HTMLAudioElement;
        audio.currentTime = 5;
        audio.dispatchEvent(new Event("timeupdate"));
        audio.dispatchEvent(new Event("play"));
        await tick();

        expect(visibleText()).toContain("0:05 / 0:14");
    });
});

describe("an audio file in chat", () => {
    let target: HTMLElement;
    const shown: { $destroy: () => void }[] = [];
    let pause: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
        pause = vi.fn();
        HTMLMediaElement.prototype.pause = pause;
        vi.mocked(saveMessageFiles).mockClear().mockResolvedValue(undefined);
    });

    afterEach(() => {
        shown.splice(0).forEach((component) => component.$destroy());
        target.remove();
    });

    const visibleText = () => (target.textContent ?? "").replace(/\s+/g, " ").trim();

    async function show(
        filename: string,
        extra: Partial<ChatMessageContent> = {},
        messageId?: string,
        galleryPosition?: number
    ) {
        const holder = document.createElement("div");
        target.appendChild(holder);
        shown.push(
            new MessageAudioFile({
                target: holder,
                props: {
                    content: readable(
                        content({ url: "blob:https://play.test/" + filename, filename, body: filename, ...extra })
                    ),
                    galleryPosition,
                },
                context: new Map([[MESSAGE_SENDER_CONTEXT, { name: "Imagine [Music]", isMine: false, messageId }]]),
            })
        );
        await tick();
        return holder;
    }

    it("names a file with a machine-made name after its sender, and keeps the real name for Download", async () => {
        const holder = await show("ed481479-5635-4eea-af1c-d3686553d637.mp3");

        expect(holder.querySelector("[data-testid=audioFileTitle]")?.textContent?.trim()).toBe(
            "Audio from Imagine [Music]"
        );
        expect(visibleText()).not.toContain("ed481479");

        (holder.querySelector("button[aria-label=Download]") as HTMLButtonElement).click();

        expect(saveMessageFiles).toHaveBeenCalledWith([
            {
                url: "blob:https://play.test/ed481479-5635-4eea-af1c-d3686553d637.mp3",
                name: "ed481479-5635-4eea-af1c-d3686553d637.mp3",
            },
        ]);
    });

    it("shows a name a person gave the file, tidied, with its type", async () => {
        const holder = await show("Desert_Drive.mp3");

        expect(holder.querySelector("[data-testid=audioFileTitle]")?.textContent?.trim()).toBe("Desert Drive");
        expect(visibleText()).toContain("MP3");
    });

    it("can be played as soon as the file is here, before the browser has read anything of it", async () => {
        const holder = await show("Desert Drive.mp3");

        expect(visibleText()).not.toContain("Loading");
        expect((holder.querySelector(".voice-play") as HTMLButtonElement).disabled).toBe(false);
    });

    it("says when the file can't play here and keeps Download", async () => {
        const holder = await show("old-recording.wma");
        holder.querySelector("audio")?.dispatchEvent(new Event("error"));
        await tick();

        expect(visibleText()).toContain("Can't play this file here");
        expect(holder.querySelector("audio")).toBeNull();
        expect(holder.querySelector("button[aria-label=Download]")).not.toBeNull();
    });

    it("says when the file could not be fetched instead of loading for ever", async () => {
        const holder = await show("Desert Drive.mp3", { url: undefined, mediaFailed: true });

        expect(visibleText()).toContain("Couldn't load this file. Reopen the chat to try again.");
        expect(visibleText()).not.toContain("Loading");
        // Nothing arrived, so there is nothing to download
        expect(holder.querySelector("button[aria-label=Download]")).toBeNull();
        expect((holder.querySelector(".voice-play") as HTMLButtonElement).disabled).toBe(true);
        expect(holder.querySelector("audio")).toBeNull();
    });

    it("says a carried note that did not come along is gone, and keeps the words heard in it", async () => {
        const holder = await show("Voice message", {
            url: undefined,
            mediaGone: true,
            isVoice: true,
            voiceDuration: 4,
            transcript: { state: "heard", text: "Can you keep this menu?" },
        });

        expect(visibleText()).toContain("This file is gone");
        expect(visibleText()).toContain("Can you keep this menu?");
        expect(visibleText()).not.toContain("Loading");
        expect((holder.querySelector(".voice-play") as HTMLButtonElement).disabled).toBe(true);
    });

    it("says under a note that it was not heard well, apart from one it could not listen to", async () => {
        const note = { isVoice: true, voiceDuration: 4 };
        const unclear = await show("Voice message", { ...note, transcript: { state: "failed", unclear: true } });
        expect(unclear.querySelector("[data-testid=voiceTranscriptUnclear]")).not.toBeNull();
        expect(unclear.querySelector("[data-testid=voiceTranscriptFailed]")).toBeNull();
    });

    it("opens in the player from where the card was, and the card stops", async () => {
        vi.mocked(openSongInPlayer).mockClear();
        const holder = await show("Desert Drive.mp3", {}, "$song");
        const audio = holder.querySelector("audio") as HTMLAudioElement;
        audio.currentTime = 44;
        pause.mockClear();

        (holder.querySelector("[data-testid=audioOpenInPlayer]") as HTMLButtonElement).click();

        expect(openSongInPlayer).toHaveBeenCalledWith({
            url: "blob:https://play.test/Desert Drive.mp3",
            name: "Desert Drive.mp3",
            senderName: "Imagine [Music]",
            sentByMe: false,
            key: "$song",
            at: 44,
        });
        expect(pause.mock.contexts).toContain(audio);
        expect(holder.querySelector("[data-testid=audioOpenInPlayer]")?.textContent?.trim()).toBe("Open in player");
    });

    it("opens a file of a gallery message under the key the chat's Files list it by", async () => {
        vi.mocked(openSongInPlayer).mockClear();
        const gallery = {
            id: "$gallery",
            type: "gallery",
            sharedFile: undefined,
        } as unknown as ChatMessage;
        const files = [
            { url: "blob:https://play.test/cover.png", name: "cover.png" },
            { url: "blob:https://play.test/Desert Drive.mp3", name: "Desert Drive.mp3" },
        ];
        const listed = sharedItemsOf(
            [gallery],
            () => undefined,
            () => false,
            () => files
        ).files.find((file) => file.name === "Desert Drive.mp3");
        const holder = await show("Desert Drive.mp3", {}, "$gallery", 1);

        (holder.querySelector("[data-testid=audioOpenInPlayer]") as HTMLButtonElement).click();

        expect(listed?.key).toBeDefined();
        expect(vi.mocked(openSongInPlayer).mock.calls[0]?.[0].key).toBe(listed?.key);
    });

    it("opens a song a bot sent with no file name, by the name its link ends with (#1803)", async () => {
        vi.mocked(openSongInPlayer).mockClear();
        const holder = document.createElement("div");
        target.appendChild(holder);
        shown.push(
            new MessageAudioFile({
                target: holder,
                props: {
                    content: readable(content({ url: "https://uploader.test/upload-file/Desert%20Drive.mp3?sig=1" })),
                },
                context: new Map([
                    [MESSAGE_SENDER_CONTEXT, { name: "Imagine [Music]", isMine: false, messageId: "$song" }],
                ]),
            })
        );
        await tick();

        expect(holder.querySelector("[data-testid=audioOpenInPlayer]")?.textContent?.trim()).toBe("Open in player");
        expect(visibleText()).toContain("MP3");
        (holder.querySelector("[data-testid=audioOpenInPlayer]") as HTMLButtonElement).click();
        expect(vi.mocked(openSongInPlayer).mock.calls[0]?.[0].name).toBe("Desert Drive.mp3");
    });

    it("shows no player row for a link with no audio ending, or for a voice note with an audio link", async () => {
        const holder = document.createElement("div");
        target.appendChild(holder);
        shown.push(
            new MessageAudioFile({
                target: holder,
                props: { content: readable(content({ url: "https://uploader.test/upload-file/7f3a?sig=1" })) },
            })
        );
        const voice = document.createElement("div");
        target.appendChild(voice);
        shown.push(
            new MessageAudioFile({
                target: voice,
                props: {
                    content: readable(
                        content({
                            url: "https://uploader.test/upload-file/note.ogg",
                            isVoice: true,
                            voiceDuration: 5,
                            voiceWaveform: [0.2, 0.5],
                        })
                    ),
                },
            })
        );
        await tick();

        expect(holder.querySelector("[data-testid=audioOpenInPlayer]")).toBeNull();
        expect(voice.querySelector("[data-testid=audioOpenInPlayer]")).toBeNull();
    });

    it("has no player button for a voice note, or for a file that couldn't be fetched", async () => {
        const voice = await show("Voice message", {
            isVoice: true,
            voiceDuration: 14,
            voiceWaveform: [0.2, 0.5],
        });
        const missing = await show("Desert Drive.mp3", { url: undefined, mediaFailed: true });

        expect(voice.querySelector("[data-testid=audioOpenInPlayer]")).toBeNull();
        expect(missing.querySelector("[data-testid=audioOpenInPlayer]")).toBeNull();
    });

    it("keeps no focus after a click, so the game's keys still walk, but keeps it for the keyboard", async () => {
        const holder = await show("Desert Drive.mp3");
        const speed = holder.querySelector(".voice-speed") as HTMLButtonElement;

        speed.focus();
        speed.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
        expect(document.activeElement).not.toBe(speed);

        // Enter or Space on a focused button clicks it with no count of clicks
        speed.focus();
        speed.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
        expect(document.activeElement).toBe(speed);
    });

    it("plays one audio at a time: starting a second pauses the first", async () => {
        const first = await show("Desert Drive.mp3");
        const second = await show("ambient-loop.mp3");
        const firstAudio = first.querySelector("audio") as HTMLAudioElement;
        const secondAudio = second.querySelector("audio") as HTMLAudioElement;

        firstAudio.dispatchEvent(new Event("play"));
        secondAudio.dispatchEvent(new Event("play"));

        expect(pause.mock.contexts).toContain(firstAudio);
        expect(pause.mock.contexts).not.toContain(secondAudio);
    });
});
