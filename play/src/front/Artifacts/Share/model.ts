import type { ArtifactChat } from "../ArtifactApi";
import type { PublishState } from "../publishState";

/** What the window knows of the creation, as the server last confirmed it (a choice on its way shows as `busy`). */
export interface ShareModel {
    id: string;
    chat: ArtifactChat | undefined;
    title: string;
    /** The version a link opens, or the latest while none does: the one the picture is of. */
    pictureVersion: number;
    /** Changes when who can open it does, so the picture is read again. */
    sharedChoices: number;
    credit: string;
    makerName: string;
    shownVersion: number;
    latest: number;
    isLatest: boolean;
    openScope: string | undefined;
    publication: PublishState;
    linkOpens: boolean;
    link: string | undefined;
    inItsChat: boolean;
    peopleHere: string[];
    justYouHelp: string;
    compact: boolean;
    publishedWhen: string;
    busy: boolean;
    publishing: boolean;
    failed: "publish" | "share" | "unpublish" | undefined;
    copied: "no" | "yes" | "failed";
    canShare: boolean;
}

export interface ShareActions {
    close: () => void;
    setAccess: (scope: "me" | "chat" | "link") => void;
    /** Takes the link back (and the Discover listing), then keeps it as asked. */
    stop: (then: "me" | "chat") => Promise<boolean>;
    publishAndCopy: () => void;
    publish: () => void;
    copyLink: () => void;
    shareLink: () => void;
    backToLatest: () => void;
    /** Shows it on Discover, publishing it first when nothing is published. */
    listOnDiscover: () => void;
    seeOnDiscover: () => void;
    seeInLibrary: (teamId: string) => void;
    pictureSaved: () => void;
    /** Only when the maker's own Brick made it: opens that chat with the words filled in. */
    askBrick: ((words: string) => void) | undefined;
}
