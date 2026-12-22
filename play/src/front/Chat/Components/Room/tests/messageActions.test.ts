import { describe, expect, it } from "vitest";
import type { ChatMessageContent } from "../../../Connection/ChatConnection";
import {
    areAllPhotos,
    getCopyableText,
    getForwardableWords,
    getMediaCaption,
    getSaveableFiles,
    previewLine,
    summarizeForReply,
} from "../MessageActions/messageActions";

function content(partial: Partial<ChatMessageContent>): ChatMessageContent {
    return { body: "", url: undefined, urls: undefined, filename: undefined, fileNames: undefined, ...partial };
}

describe("message actions", () => {
    it("keeps an SVG data image as a photo for replies, saving and mobile preparation", () => {
        const svg = "data:image/svg+xml;base64,PHN2Zy8+";
        const image = content({ body: "Our logo", url: svg, filename: "logo.svg" });
        expect(getSaveableFiles("image", image)).toEqual([{ url: svg, name: "logo.svg" }]);
        expect(areAllPhotos(getSaveableFiles("image", image))).toBe(true);
        expect(summarizeForReply("image", image)).toEqual({
            kind: "photos",
            count: 1,
            thumbnail: svg,
            caption: "Our logo",
        });
    });

    it("saves every photo of a gallery under its uploaded name, not only the first", () => {
        const gallery = content({
            url: "https://cdn.example/a1b2.png",
            urls: ["https://cdn.example/c3d4.jpg"],
            fileNames: ["IMG_2511.png", "IMG_2512.jpg"],
        });
        expect(getSaveableFiles("gallery", gallery)).toEqual([
            { url: "https://cdn.example/a1b2.png", name: "IMG_2511.png" },
            { url: "https://cdn.example/c3d4.jpg", name: "IMG_2512.jpg" },
        ]);
        expect(areAllPhotos(getSaveableFiles("gallery", gallery))).toBe(true);
    });

    it("saves a file listed twice once, and keeps every other name with its own file", () => {
        const gallery = content({
            url: "https://cdn.example/a1b2.png",
            urls: ["https://cdn.example/a1b2.png", "https://cdn.example/c3d4.jpg"],
            fileNames: ["IMG_2511.png", "IMG_2511 copy.png", "IMG_2512.jpg"],
        });
        expect(getSaveableFiles("gallery", gallery)).toEqual([
            { url: "https://cdn.example/a1b2.png", name: "IMG_2511.png" },
            { url: "https://cdn.example/c3d4.jpg", name: "IMG_2512.jpg" },
        ]);
    });

    it("uses a Matrix file's body as its name, since its URL has no extension", () => {
        const matrixImage = content({
            body: "Holiday photo.png",
            url: "https://matrix.example/_matrix/media/v3/download/x/abc",
        });
        expect(getSaveableFiles("image", matrixImage)[0].name).toBe("Holiday photo.png");
        // ...and that name is not offered as text to copy.
        expect(getCopyableText("image", matrixImage)).toBeUndefined();
    });

    it("falls back to the URL's last segment when no name is known", () => {
        expect(getSaveableFiles("file", content({ url: "https://cdn.example/files/report%201.pdf?x=1" }))[0].name).toBe(
            "report 1.pdf"
        );
    });

    it("names an SVG picture with no known name image.svg, not part of its data", () => {
        const svg = "data:image/svg+xml;base64,PHN2Zy8+";
        expect(getSaveableFiles("image", content({ url: svg }))).toEqual([{ url: svg, name: "image.svg" }]);
    });

    it("offers nothing to save on a text message", () => {
        expect(getSaveableFiles("proximity", content({ body: "hello" }))).toEqual([]);
    });

    it("copies the text of a message, or the caption sent with a photo", () => {
        expect(getCopyableText("proximity", content({ body: "  Meeting at 3  " }))).toBe("Meeting at 3");
        expect(
            getCopyableText(
                "image",
                content({ body: "Look at this", url: "https://cdn.example/a.png", filename: "a.png" })
            )
        ).toBe("Look at this");
        expect(getCopyableText("gallery", content({ url: "https://cdn.example/a.png" }))).toBeUndefined();
    });

    it("strips HTML from a formatted Matrix body before copying", () => {
        expect(getCopyableText("text", content({ body: "<p>Hello <b>there</b> &amp; welcome</p>" }))).toBe(
            "Hello there & welcome"
        );
    });

    it("describes a gallery reply as photos with a thumbnail instead of an empty box", () => {
        const summary = summarizeForReply(
            "gallery",
            content({ url: "https://cdn.example/a.png", urls: ["https://cdn.example/b.jpg"] })
        );
        expect(summary).toEqual({
            kind: "photos",
            count: 2,
            thumbnail: "https://cdn.example/a.png",
            caption: undefined,
        });
    });

    it("describes a file reply by its name", () => {
        const summary = summarizeForReply(
            "file",
            content({ url: "https://cdn.example/x.pdf", filename: "Quest plan.pdf" })
        );
        expect(summary).toEqual({ kind: "files", count: 1, name: "Quest plan.pdf", caption: undefined });
    });

    it("describes a text reply by its text", () => {
        expect(summarizeForReply("proximity", content({ body: "Hi" }))).toEqual({ kind: "text", text: "Hi" });
    });

    describe("the caption under a picture or video", () => {
        it("is not the file name a Matrix picture carries as its body", () => {
            expect(getMediaCaption(content({ body: "image.png", filename: "image.png" }))).toBeUndefined();
            expect(getMediaCaption(content({ body: " image.png ", filename: "image.png" }))).toBeUndefined();
        });

        it("is the text a sender typed, with or without a file name beside it", () => {
            expect(getMediaCaption(content({ body: "Our logo", filename: "logo.svg" }))).toBe("Our logo");
            // Nearby chat and bots: the file name is separate, the body is the caption.
            expect(getMediaCaption(content({ body: "Look at this" }))).toBe("Look at this");
        });

        it("is empty without text", () => {
            expect(getMediaCaption(content({ body: "", filename: "photo.png" }))).toBeUndefined();
            expect(getMediaCaption(content({ body: "   " }))).toBeUndefined();
        });
    });
});

describe("the line a chat list row and a notification show", () => {
    const labels = {
        photo: "Photo",
        photos: (count: number) => `${count} photos`,
        files: (count: number) => `${count} files`,
        video: "Video",
        voice: "Voice",
        audio: "Audio",
    };

    it("says Photo for an image whose body is its file name", () => {
        const image = content({ body: "IMG_4821.jpg", filename: "IMG_4821.jpg" });
        expect(previewLine("image", image, labels)).toBe("Photo");
    });

    it("shows the caption of an image sent with one", () => {
        const image = content({ body: "Look at the new map!", filename: "IMG_5530.jpg" });
        expect(previewLine("image", image, labels)).toBe("Look at the new map!");
    });

    it("says Video for a video and keeps its caption", () => {
        const video = content({ body: "VID_1930.mp4", filename: "VID_1930.mp4" });
        expect(previewLine("video", video, labels)).toBe("Video");
        expect(previewLine("video", { ...video, body: "Mariam at the HQ" }, labels)).toBe("Mariam at the HQ");
    });

    it("tells a voice message from an audio file", () => {
        const voice = content({
            body: "voice-message.ogg",
            filename: "voice-message.ogg",
            isVoice: true,
        });
        const song = content({ body: "Interview-final.mp3", filename: "Interview-final.mp3" });
        expect(previewLine("audio", voice, labels)).toBe("Voice");
        expect(previewLine("audio", song, labels)).toBe("Audio");
    });

    it("counts several documents as files, not photos", () => {
        const documents = content({ body: "a.pdf", fileNames: ["a.pdf", "b.docx"] });
        expect(previewLine("gallery", documents, labels)).toBe("2 files");
    });

    it("does not need the file to be loaded: a message that has just arrived has no URL yet", () => {
        const arriving = content({ body: "IMG_4821.jpg", filename: "IMG_4821.jpg", url: undefined });
        expect(previewLine("image", arriving, labels)).toBe("Photo");
    });

    it("keeps the file name of a document", () => {
        const pdf = content({ body: "Budget-Q4.pdf", filename: "Budget-Q4.pdf" });
        expect(previewLine("file", pdf, labels)).toBe("Budget-Q4.pdf");
    });

    it("keeps the text of a text message as it was sent", () => {
        expect(previewLine("text", content({ body: "See you at the HQ in five" }), labels)).toBe(
            "See you at the HQ in five"
        );
        expect(previewLine("text", content({ body: "<b>bold</b> news" }), labels)).toBe("<b>bold</b> news");
    });

    it("counts the photos of a gallery", () => {
        const gallery = content({
            body: "a.jpg",
            url: "blob:chat/e1.jpg",
            urls: ["blob:chat/e2.jpg"],
            fileNames: ["a.jpg", "b.jpg"],
        });
        expect(previewLine("gallery", gallery, labels)).toBe("2 photos");
    });
});

describe("a forwarded message", () => {
    const forwarded = (note: string, words: string, extra: Partial<ChatMessageContent> = {}) =>
        content({ body: "", forwarded: { note, words }, ...extra });

    it("copies the note, then the forwarded words", () => {
        expect(getCopyableText("text", forwarded("Draft a booking email", "Cheapest: Pegasus, 96 KD"))).toBe(
            "Draft a booking email\n\nCheapest: Pegasus, 96 KD"
        );
        expect(getCopyableText("text", forwarded("", "Only the words"))).toBe("Only the words");
    });

    it("copies the words of a forwarded file, whose body holds only its name", () => {
        const file = forwarded("See page 3", "Quarterly numbers", { filename: "q3.pdf", body: "q3.pdf" });
        expect(getCopyableText("file", file)).toBe("See page 3\n\nQuarterly numbers");
    });

    it("has nothing to copy when it was forwarded with no words and no note", () => {
        expect(getCopyableText("file", forwarded("", "", { filename: "q3.pdf", body: "q3.pdf" }))).toBeUndefined();
    });

    it("shows the note, else the forwarded words, as its line in a list of chats", () => {
        const labels = {
            photo: "Photo",
            photos: (count: number) => `${count} photos`,
            files: (count: number) => `${count} files`,
            video: "Video",
            voice: "Voice",
            audio: "Audio",
        };
        expect(previewLine("text", forwarded("Look at this", "Words"), labels)).toBe("Look at this");
        expect(previewLine("text", forwarded("", "Words"), labels)).toBe("Words");
        expect(previewLine("image", forwarded("", "", { filename: "a.jpg", body: "a.jpg" }), labels)).toBe("Photo");
        expect(previewLine("image", forwarded("My note", "", { filename: "a.jpg", body: "a.jpg" }), labels)).toBe(
            "My note"
        );
    });
});

describe("the words of a message that may be forwarded", () => {
    it("are the body as it was written: code and symbols are not read as markup", () => {
        const body = "  Use <b>bold</b> and &copy; in `a < b && c`\n";
        expect(getForwardableWords("text", content({ body }))).toBe("Use <b>bold</b> and &copy; in `a < b && c`");
    });

    it("are the plain words of a reply, not its HTML form", () => {
        expect(getForwardableWords("text", content({ body: "<em>See</em> you", plainBody: "*See* you" }))).toBe(
            "*See* you"
        );
    });

    it("copy a forwarded note and words without reading either as markup a second time", () => {
        expect(getCopyableText("text", content({ body: "", forwarded: { note: "a &lt; b", words: "<b>c</b>" } }))).toBe(
            "a &lt; b\n\n<b>c</b>"
        );
    });
});
