import { get } from "svelte/store";
import LL from "../../../../../i18n/i18n-svelte";
import { artifactBadge } from "../../../../Artifacts/artifactBadge";
import { openChatFileInViewer } from "../../../../FileViewer/openFileViewer";
import type { SaveableFile } from "./messageActions";

/** Opens a page file in the side window on its code: nothing of the page runs. */
export function openPageCode(file: SaveableFile, senderName: string | undefined): void {
    const card = { title: file.name, badge: artifactBadge("page", get(LL)) };
    openChatFileInViewer({ url: file.url, name: file.name, card, senderName, sentByMe: false, showCode: true });
}
