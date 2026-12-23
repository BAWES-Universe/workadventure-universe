import { openModal } from "svelte-modals";
import TemplateList from "./TemplateList.svelte";
import TemplateSheet from "./TemplateSheet.svelte";

/** A template opened from Discover: the listed version, and what its card says for a guest. */
export interface DiscoverOpening {
    version: number;
    guest?: { name: string; maker: string; anonymous: boolean; signIn: () => void };
}

/** A template's look before creating (game #2008): its own sheet, with Create Brick, Star and Cancel. */
export function openTemplateSheet(templateId: string, discover?: DiscoverOpening): void {
    openModal(TemplateSheet, { templateId, discover });
}

/** "Start from a template": the three short lists. */
export function openTemplateList(): void {
    openModal(TemplateList);
}
