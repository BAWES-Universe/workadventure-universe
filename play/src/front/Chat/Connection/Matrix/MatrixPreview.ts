import type { Room } from "matrix-js-sdk";
import { fileKindOf } from "../../../FileViewer/fileKinds";
import { MAX_THUMB, byteLimit, convertFile, queuePreview } from "../../../FileViewer/preview/preview";

function base64(bytes: ArrayBuffer) {
    return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/=+$/, "");
}

/** Locks a file or picture with a key of its own (a Matrix v2 attachment). Only the encrypted message carries the key. */
export async function sealAttachment(bytes: ArrayBuffer) {
    const key = await crypto.subtle.generateKey({ name: "AES-CTR", length: 256 }, true, ["encrypt", "decrypt"]);
    const counter = new Uint8Array(16);
    crypto.getRandomValues(counter.subarray(0, 8));
    const encrypted = await crypto.subtle.encrypt({ name: "AES-CTR", counter, length: 64 }, key, bytes);
    const digest = await crypto.subtle.digest("SHA-256", encrypted);
    return {
        encrypted,
        fields: {
            v: "v2",
            key: await crypto.subtle.exportKey("jwk", key),
            iv: base64(counter.buffer),
            hashes: { sha256: base64(digest) },
        },
    };
}

async function make(room: Room, file: File, plain: () => boolean, controller: AbortController) {
    const live = () => !controller.signal.aborted;
    const convert = (source: File) =>
        plain() && live() ? convertFile(source, { sending: true }, controller.signal) : Promise.resolve(undefined);
    const result = await queuePreview(undefined, live, async () => {
        const { renderFile } = await import("../../../FileViewer/preview/render");
        return live() ? renderFile(file, convert) : {};
    });
    if (!live() || !result.picture?.startsWith("data:image/jpeg;base64,")) return undefined;
    const bytes = Uint8Array.from(atob(result.picture.split(",")[1]), (char) => char.charCodeAt(0));
    if (!bytes.length || bytes.length > MAX_THUMB) return undefined;
    const thumbnail_info = { mimetype: "image/jpeg", w: 740, h: 444, size: bytes.length };
    if (!plain()) {
        if (!room.hasEncryptionStateEvent()) return undefined;
        const { encrypted, fields } = await sealAttachment(bytes.buffer);
        if (!live() || !room.hasEncryptionStateEvent()) return undefined;
        const response = await room.client.uploadContent(new Blob([encrypted]), {
            includeFilename: false,
            type: "application/octet-stream",
            abortController: controller,
        });
        return { thumbnail_info, thumbnail_file: { ...fields, url: response.content_uri } };
    }
    const response = await room.client.uploadContent(new Blob([bytes], { type: "image/jpeg" }), {
        name: "preview.jpg",
        type: "image/jpeg",
        abortController: controller,
    });
    return plain() ? { thumbnail_info, thumbnail_url: response.content_uri } : undefined;
}

/** Forwarded files have no reliable provenance. Never send them to the converter. */
export async function senderPreview(room: Room, file: File, isPlain: () => boolean) {
    if (
        !file.size ||
        file.size > byteLimit() ||
        file.type.startsWith("audio/") ||
        fileKindOf(file.name) === "audio" ||
        /\.html?$/i.test(file.name) ||
        typeof room.hasEncryptionStateEvent !== "function"
    )
        return undefined;
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<undefined>((resolve) => {
        timeout = setTimeout(() => {
            controller.abort();
            resolve(undefined);
        }, 2000);
    });
    const plain = () => room.hasEncryptionStateEvent() === false && isPlain();
    try {
        return await Promise.race([make(room, file, plain, controller), deadline]);
    } catch {
        return undefined;
    } finally {
        clearTimeout(timeout);
    }
}
