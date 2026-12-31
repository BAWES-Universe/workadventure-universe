import { openArtifactFromLink } from "../../../Artifacts/openArtifact";
import { CHAT_VIEWER_KINDS, fileKindOf } from "../../../FileViewer/fileKinds";
import { openChatFileInViewer } from "../../../FileViewer/openFileViewer";
import { fileLink } from "../BrickFiles";
import { driveView, type DriveItem } from "./Drive";

/**
 * A tap on a thing of the Drive: a file the window can show opens beside the Drive, another one in a new tab; a Page as
 * any Page does; a folder of a computer inside the Drive. False when there is nowhere to open it from.
 */
export function openDriveItem(item: DriveItem, brickName: string): boolean {
    if (item.type === "page") {
        openArtifactFromLink(item.id, item.name);
        return true;
    }
    if (item.type === "folder") {
        driveView.set({ screen: "computer", botId: item.botId, path: item.name });
        return true;
    }
    const href = fileLink(item.store);
    if (!href) return false;
    openFile(item.name, href, item.from === "you", brickName);
    return true;
}

export function openFile(name: string, href: string, sentByMe: boolean, brickName: string): void {
    const kind = fileKindOf(name);
    if (kind && (kind === "image" || CHAT_VIEWER_KINDS.has(kind))) {
        openChatFileInViewer({ url: href, name, sentByMe, senderName: brickName });
        return;
    }
    window.open(href, "_blank", "noopener,noreferrer");
}
