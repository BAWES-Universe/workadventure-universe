import { derived, readable, type Readable } from "svelte/store";
import LL from "../../../i18n/i18n-svelte";
import { createLayerPictures } from "../Components/UserList/LayerPictures";
import { defaultWoka } from "../Connection/Matrix/MatrixChatConnection";
import { bricksPageOpenStore } from "../Stores/ChatStore";
import { openBrickChat } from "./BrickChat";
import { pickedMeetRequest, waitingMeetRequests } from "./MeetStores";
import { myBricksStore } from "./MyBricksStore";
import type { NeedsYouRow } from "./NeedsYou";

/** "Adam would like to meet you" under Needs you on the Bricks page: it opens the Brick chat where the card is. */
const pictureOf = createLayerPictures();

export const meetNeedsYouRows: Readable<NeedsYouRow[]> = derived(
    [waitingMeetRequests, myBricksStore, LL],
    ([$requests, $bricks, $LL], set) => {
        const brick = ($bricks ?? []).find((one) => one.isDefault);
        if ($requests.length === 0 || !brick) {
            set([]);
            return undefined;
        }
        const pictures = $requests.map((request) => pictureOf(request) ?? readable<string | undefined>(undefined));
        return derived(pictures, (sources) =>
            $requests.map(
                (request, i): NeedsYouRow => ({
                    key: `meet:${request.uuid}`,
                    title: $LL.chat.meet.wantsToMeet({ name: request.name }),
                    sub: request.sharedWorld ? $LL.chat.meet.alsoIn({ world: request.sharedWorld }) : undefined,
                    picture: { src: sources[i] ?? defaultWoka },
                    button: $LL.chat.brick.work.see(),
                    open: () => {
                        pickedMeetRequest.set(request.uuid);
                        bricksPageOpenStore.set(false);
                        openBrickChat(brick.id).catch((error) => console.error(error));
                    },
                })
            )
        ).subscribe(set);
    },
    [] as NeedsYouRow[]
);
