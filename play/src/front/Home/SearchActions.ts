import type { Readable } from "svelte/store";
import { derived } from "svelte/store";
import { openModal } from "svelte-modals";
import LL from "../../i18n/i18n-svelte";
import { openYourArtifacts } from "../Artifacts/openYourArtifacts";
import { openAppsPage } from "../Chat/Bricks/Apps/OpenApps";
import NewBrickDialog from "../Chat/Bricks/NewBrickDialog.svelte";
import { openUsagePage } from "../Chat/Bricks/OpenUsage";
import { startNewChat } from "../Chat/Components/Header/startNewChat";
import {
    canEditName,
    canReportProblem,
    editAvatar,
    editCameraAndMicrophone,
    editCompanion,
    editName,
    reportProblem,
} from "../Components/ActionBar/MenuIcons/ProfileActions";
import { openOrbitPage } from "../external-modules/admin-api/index";
import { inviteUserActivated, showMenuItem, showSettingsPage, SubMenusInterface } from "../Stores/MenuStore";
import { homeSheetStore } from "./HomeSheets";
import { openHomeTab } from "./HomeTabs";
import { orbitInReachStore } from "./OrbitReach";

/** Something one can do, found by what it is called or by what people call it. */
export interface SearchAction {
    id: string;
    title: string;
    /** Where it is, for the next time. */
    hint: string;
    words: string;
    run: () => void;
}

/** What someone with an account can do from the search, whatever tab they are on. */
export const searchActionsStore: Readable<SearchAction[]> = derived(
    [LL, orbitInReachStore, inviteUserActivated],
    ([$LL, orbit, $canInvite]) => {
        const { you, tabs, create, space, requests, search } = $LL.home;
        const words = search.words;
        const inYou = tabs.you();
        const inNew = create.title();

        const inChats = (open: () => void) => () => {
            openHomeTab("chats");
            open();
        };
        const inOrbit = (path: string) => () => openOrbitPage(path);
        const action = (id: string, title: string, hint: string, more: string, run: () => void): SearchAction => ({
            id,
            title,
            hint,
            words: more,
            run,
        });

        return [
            action("avatar", you.avatar(), inYou, words.avatar(), editAvatar),
            action("companion", you.companion(), inYou, words.companion(), editCompanion),
            action("camera", you.cameraAndMic(), inYou, words.camera(), editCameraAndMicrophone),
            action("status", you.yourStatus(), inYou, words.status(), () => homeSheetStore.set({ kind: "status" })),
            ...(canEditName() ? [action("name", you.editName(), inYou, words.name(), editName)] : []),
            action("newBrick", create.brick(), inNew, words.newBrick(), () => openModal(NewBrickDialog)),
            action(
                "newGroup",
                create.group(),
                inNew,
                words.newGroup(),
                inChats(() => startNewChat("newGroup"))
            ),
            action(
                "findGroup",
                create.findGroup(),
                inNew,
                "",
                inChats(() => startNewChat("findGroup"))
            ),
            action(
                "newFolder",
                create.folder(),
                inNew,
                "",
                inChats(() => startNewChat("newFolder"))
            ),
            ...($canInvite
                ? [
                      action("invite", create.invite(), inNew, words.invite(), () =>
                          homeSheetStore.set({ kind: "invite" })
                      ),
                  ]
                : []),
            ...(orbit
                ? [
                      action("newRoom", create.room(), inNew, words.newRoom(), inOrbit("/admin/rooms/new")),
                      action(
                          "newUniverse",
                          create.universe(),
                          inNew,
                          words.newUniverse(),
                          inOrbit("/admin/universes/new")
                      ),
                      action("privacy", you.whoSeesYou(), inYou, words.privacy(), inOrbit("/admin/sharing")),
                      action("page", you.yourPage(), inYou, "", inOrbit("/admin/you")),
                      action("passport", you.passport(), inYou, words.passport(), inOrbit("/admin/you/passport")),
                      action("timeline", you.timeline(), inYou, words.timeline(), inOrbit("/admin/you/activity")),
                      action("keys", you.aiKeys(), inYou, words.keys(), inOrbit("/admin/you/ai-keys")),
                  ]
                : []),
            action("requests", requests.title(), tabs.chats(), words.requests(), () =>
                homeSheetStore.set({ kind: "requests" })
            ),
            action("stars", space.starred(), tabs.space(), words.stars(), () => openHomeTab("space")),
            action("made", you.thingsYouMade(), inYou, words.made(), openYourArtifacts),
            action(
                "usage",
                you.usage(),
                inYou,
                words.usage(),
                inChats(() => openUsagePage())
            ),
            action("apps", you.apps(), inYou, words.apps(), inChats(openAppsPage)),
            action("notifications", you.notifications(), inYou, words.notifications(), () =>
                showSettingsPage("notifications")
            ),
            action("sound", $LL.menu.settings.tabs.soundAndVideo(), inYou, words.sound(), () =>
                showSettingsPage("sound")
            ),
            action("language", you.language(), inYou, words.language(), () => showSettingsPage("general")),
            action("settings", you.allSettings(), inYou, words.settings(), () =>
                showMenuItem(SubMenusInterface.settings)
            ),
            ...(canReportProblem()
                ? [action("report", you.report(), inYou, words.report(), () => void reportProblem())]
                : []),
        ];
    }
);

const letters = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();

/** The actions every word of the query is found in, the ones called so first. */
export function findActions(actions: readonly SearchAction[], query: string, most = 5): SearchAction[] {
    const asked = letters(query).split(/\s+/).filter(Boolean);
    if (asked.length === 0) return [];
    const hits = (text: string) => {
        const parts = letters(text).split(/\s+/);
        return asked.every((word) => parts.some((part) => part.startsWith(word)));
    };
    const byName = actions.filter(({ title }) => hits(title));
    const byWords = actions.filter((action) => !byName.includes(action) && hits(`${action.title} ${action.words}`));
    return [...byName, ...byWords].slice(0, most);
}
