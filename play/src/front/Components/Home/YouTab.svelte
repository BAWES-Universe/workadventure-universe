<script lang="ts">
    import { onMount, setContext } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { openYourArtifacts } from "../../Artifacts/openYourArtifacts";
    import { yourArtifactsList } from "../../Artifacts/chatArtifactsList";
    import { openAppsPage } from "../../Chat/Bricks/Apps/OpenApps";
    import BrickPicture from "../../Chat/Bricks/BrickPicture.svelte";
    import { myBricksStore } from "../../Chat/Bricks/MyBricksStore";
    import { openUsagePage } from "../../Chat/Bricks/OpenUsage";
    import { leaveChat } from "../../Chat/ChatBack";
    import { chatSheetLayoutStore } from "../../Chat/ChatSheetStore";
    import { bricksPageOpenStore } from "../../Chat/Stores/ChatStore";
    import { ENABLE_OPENID } from "../../Enum/EnvironmentVariable";
    import { openOrbitPage } from "../../external-modules/admin-api/index";
    import { orbitInReachStore } from "../../Home/OrbitReach";
    import { countLocaleStore } from "../../Home/Digits";
    import { glanceStore, refreshGlance, sayApps, sayKeys } from "../../Home/Glance";
    import { homeNavPlaceStore } from "../../Home/HomeNavPlace";
    import { homePlaceStore } from "../../Home/HomePlace";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import { openHomeTab } from "../../Home/HomeTabs";
    import { pickLanguage } from "../../Home/Language";
    import { invitationsStore, refreshInvitations } from "../../Home/Invitations";
    import { lookingInStore } from "../../Home/LookIn";
    import { moodOf } from "../../Home/Mood";
    import { noticesStore, sayNotice } from "../../Home/Notices";
    import { myPlacesStore, roleIn } from "../../Home/OrbitPlaces";
    import { sayWhen } from "../../Home/placeWords";
    import { installApp } from "../../Install/InstallWiring";
    import { pushAvailability, thisDeviceStateStore, updateThisDeviceState } from "../../Notification/Push/PushDevice";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { gameSceneIsLoadedStore } from "../../Stores/GameSceneStore";
    import { availabilityStatusStore } from "../../Stores/MediaStore";
    import {
        additionalRightButtonsMenu,
        inviteUserActivated,
        showMenuItem,
        showSettingsPage,
        SubMenusInterface,
        userIsConnected,
    } from "../../Stores/MenuStore";
    import { whoIsHereStore } from "../../Stores/WhoIsHereStore";
    import { analyticsClient } from "../../Administration/AnalyticsClient";
    import { getStatusLabel } from "../../Utils/AvailabilityStatus";
    import { languageName } from "../../Utils/locales";
    import AdditionalMenuItems from "../ActionBar/MenuIcons/AdditionalMenuItems.svelte";
    import ContextualMenuItems from "../ActionBar/MenuIcons/ContextualMenuItems.svelte";
    import type { PersonalDesk } from "../ActionBar/MenuIcons/ProfileActions";
    import {
        canEditName,
        canReportProblem,
        editAvatar,
        editCameraAndMicrophone,
        editCompanion,
        editName,
        findPersonalDesk,
        reportProblem,
        unclaimPersonalDesk,
        walkToPersonalDesk,
    } from "../ActionBar/MenuIcons/ProfileActions";
    import Companion from "../Companion/Companion.svelte";
    import ExternalComponents from "../ExternalModules/ExternalComponents.svelte";
    import WokaFromUserId from "../Woka/WokaFromUserId.svelte";
    import FirstSteps from "./FirstSteps.svelte";
    import InvitationCard from "./InvitationCard.svelte";
    import RoomPicture from "./RoomPicture.svelte";
    import UniverseRow from "./UniverseRow.svelte";
    import YouRow from "./YouRow.svelte";
    import {
        IconApps,
        IconArmchair,
        IconBell,
        IconBolt,
        IconBug,
        IconChevronDown,
        IconChevronRight,
        IconDownload,
        IconEdit,
        IconEye,
        IconHeart,
        IconHistory,
        IconKey,
        IconLanguage,
        IconLayoutGrid,
        IconLogout,
        IconMicrophoneOn,
        IconPlanet,
        IconRobot,
        IconSettings,
        IconTicket,
        IconUserCircle,
        IconUserPlus,
        IconVideo,
    } from "@wa-icons";

    /**
     * You: how you look, your camera and status, what waits for you, what is yours, who can see and reach you, your AI,
     * this device, and the universes you run. Everything the profile menu holds has its place here.
     */

    // What the bar's own buttons draw themselves as, in a list.
    setContext("profileMenu", true);
    setContext("inMenu", true);

    const { canInstallStore } = installApp;
    const canShowNotifications = typeof Notification !== "undefined" || pushAvailability() === "iphone-tab";
    const artifacts = yourArtifactsList();
    const name = gameManager.playerNameStore;

    let desk: PersonalDesk | undefined;

    onMount(() => {
        // The browser's answer about notifications can change in its own settings: read it again each time.
        updateThisDeviceState();
        refreshInvitations().catch((error: unknown) => console.error(error));
        artifacts.refresh().catch((error: unknown) => console.error(error));
        if ($orbitInReachStore) refreshGlance().catch((error: unknown) => console.info("Could not count", error));
        if (!$myPlacesStore.places) myPlacesStore.refresh().catch((error: unknown) => console.error(error));
        desk = findPersonalDesk();
        const checking = setInterval(() => (desk = findPersonalDesk()), 2000);
        return () => clearInterval(checking);
    });

    $: words = $LL.home.you;
    $: orbit = $orbitInReachStore;
    $: place = $homePlaceStore;
    $: inside = !$lookingInStore && $whoIsHereStore.roomUrl !== undefined;
    // Above a phone's page there is the room itself, with you in it.
    $: head = !($chatSheetLayoutStore && inside);
    // A computer's controls are always beside the map; a phone's are above its page, when there is room.
    $: controlsHere = $homeNavPlaceStore !== "floating";
    $: bricks = ($myBricksStore ?? []).length;
    $: made = $artifacts.artifacts.length;
    $: glance = $glanceStore;
    $: lastRoom = $myPlacesStore.places?.recent.find(({ yourLastVisit }) => yourLastVisit);
    $: waiting = $invitationsStore.length + (orbit ? $noticesStore.length : 0);
    $: run = ($myPlacesStore.places?.universes ?? []).filter((universe) =>
        ["owner", "admin"].includes(roleIn(universe) ?? "")
    );

    // What a row opens shows over the map, which this page covers on a small screen.
    function toTheMap() {
        if (controlsHere) openHomeTab("map");
    }
    function openBricks() {
        leaveChat();
        openHomeTab("chats");
        bricksPageOpenStore.set(true);
    }
    function inChats(open: () => void) {
        openHomeTab("chats");
        open();
    }
    async function toDesk() {
        toTheMap();
        await walkToPersonalDesk();
    }
    async function giveDeskBack() {
        if (await unclaimPersonalDesk()) desk = findPersonalDesk();
    }
    function settings() {
        showMenuItem(SubMenusInterface.settings);
        analyticsClient.openedMenu();
    }
</script>

<div class="uh-scroll" data-testid="youTab">
    {#if head}
        <div class="head">
            {#if place}<span class="head-picture"
                    ><RoomPicture
                        roomUrl={place.url}
                        name={place.name}
                        view="door"
                        avatar={84}
                        feet={38}
                        across={0.17}
                    /></span
                >{/if}
            <span class="head-me" aria-hidden="true">
                <WokaFromUserId userId={-1} placeholderSrc="" customWidth="84px" />
                {#if $gameSceneIsLoadedStore}
                    <Companion userId={-1} placeholderSrc="data:," width="52px" height="52px" />
                {/if}
            </span>
            <div class="uh-grow head-name">
                <h2 class="uh-h">{$name}</h2>
                <p class="uh-mut">{inside && place ? words.inRoom({ room: place.name }) : words.inNoRoom()}</p>
            </div>
            {#if canEditName()}
                <button
                    type="button"
                    class="uh-ib"
                    aria-label={words.editName()}
                    title={words.editName()}
                    data-testid="youName"
                    on:click={editName}
                >
                    <IconEdit font-size="20" />
                </button>
            {/if}
        </div>
    {:else}
        <div class="uh-hd">
            <h2 class="uh-h uh-grow">{$name}</h2>
            {#if canEditName()}
                <button
                    type="button"
                    class="uh-ib g"
                    aria-label={words.editName()}
                    data-testid="youName"
                    on:click={editName}
                >
                    <IconEdit font-size="20" />
                </button>
            {/if}
        </div>
    {/if}

    <div class="looks">
        <button type="button" data-testid="youAvatar" on:click={editAvatar}>
            <span class="look"><WokaFromUserId userId={-1} placeholderSrc="" customWidth="56px" /></span>
            <span>{words.avatar()}</span>
        </button>
        <button type="button" data-testid="youCompanion" on:click={editCompanion}>
            <span class="look">
                {#if $gameSceneIsLoadedStore}
                    <Companion userId={-1} placeholderSrc="data:," width="46px" height="46px" />
                {:else}
                    <IconHeart font-size="26" />
                {/if}
            </span>
            <span>{words.companion()}</span>
        </button>
        <button type="button" data-testid="youCamera" on:click={editCameraAndMicrophone}>
            <span class="look devices"><IconVideo font-size="24" /><IconMicrophoneOn font-size="24" /></span>
            <span>{words.cameraAndMic()}</span>
        </button>
    </div>

    <div class="uh-box">
        <button
            type="button"
            class="uh-row k"
            data-testid="youStatus"
            on:click={() => homeSheetStore.set({ kind: "status" })}
        >
            <span class="status" style="--mood: {moodOf($availabilityStatusStore, $LL).color}" />
            <span class="uh-grow uh-t1">{getStatusLabel($availabilityStatusStore)}</span>
            <span class="uh-mut end">{words.status()}</span>
            <IconChevronDown font-size="18" aria-hidden="true" />
        </button>
    </div>

    {#if waiting > 0}
        <section aria-label={words.waiting()} data-testid="youWaiting">
            <div class="uh-sh">
                <h3>{words.waiting()}</h3>
                <span class="uh-count">{waiting}</span>
            </div>
            {#each $invitationsStore as invitation (invitation.id)}<InvitationCard {invitation} aside />{/each}
            {#if orbit && $noticesStore.length > 0}
                <div class="uh-box">
                    {#each $noticesStore as notice (notice.id)}
                        {@const said = sayNotice($LL, $countLocaleStore, notice)}
                        <button
                            type="button"
                            class="uh-row k"
                            data-testid="youNotice"
                            on:click={() => homeSheetStore.set({ kind: "notice", notice })}
                        >
                            <span class="uh-pic sq notice" class:key={notice.kind.startsWith("ai-key")}>
                                {#if notice.kind.startsWith("ai-key")}
                                    <IconKey font-size="22" />
                                {:else if notice.kind === "tool-signin"}
                                    <IconApps font-size="22" />
                                {:else}
                                    <IconBell font-size="22" />
                                {/if}
                            </span>
                            <span class="uh-grow">
                                <span class="uh-t1 uh-own" dir={said.asWritten && "auto"}>{said.title}</span>
                                <span class="uh-t2 uh-own" dir={said.asWritten && "auto"}>{said.hint}</span>
                            </span>
                            <IconChevronRight font-size="18" class="rtl:-scale-x-100" aria-hidden="true" />
                        </button>
                    {/each}
                </div>
            {/if}
        </section>
    {/if}

    {#if orbit}<FirstSteps />{/if}

    <div class="uh-two yours">
        <button type="button" class="uh-tile" data-testid="youBricks" on:click={openBricks}>
            {#if $myBricksStore?.[0]}
                <BrickPicture look={$myBricksStore[0].characterTextureId} size={30} />
            {:else}
                <IconRobot font-size="26" />
            {/if}
            <span>
                <span class="uh-t1">{words.yourBricks()}</span>
                <span class="uh-t2">{bricks > 0 ? words.bricksHint(bricks) : words.bricksNone()}</span>
            </span>
        </button>
        <button type="button" class="uh-tile" data-testid="youArtifacts" on:click={openYourArtifacts}>
            <span class="violet"><IconLayoutGrid font-size="26" /></span>
            <span>
                <span class="uh-t1">{words.thingsYouMade()}</span>
                <span class="uh-t2">{made > 0 ? words.madeCount(made) : words.madeHint()}</span>
            </span>
        </button>
        {#if orbit}
            <button
                type="button"
                class="uh-tile"
                data-testid="youPassport"
                on:click={() => openOrbitPage("/admin/you/passport")}
            >
                <span class="teal"><IconTicket font-size="26" /></span>
                <span>
                    <span class="uh-t1">{words.passport()}</span>
                    <span class="uh-t2"
                        >{glance?.worlds ? words.worldsVisited(glance.worlds) : words.passportHint()}</span
                    >
                </span>
            </button>
            <button
                type="button"
                class="uh-tile"
                data-testid="youTimeline"
                on:click={() => openOrbitPage("/admin/you/activity")}
            >
                <span class="gold"><IconHistory font-size="26" /></span>
                <span>
                    <span class="uh-t1">{words.timeline()}</span>
                    <span class="uh-t2">
                        {lastRoom?.yourLastVisit
                            ? words.lastAt({
                                  place: lastRoom.name,
                                  when: sayWhen($LL, lastRoom.yourLastVisit, $countLocaleStore),
                              })
                            : words.timelineHint()}
                    </span>
                </span>
            </button>
        {/if}
    </div>

    <div class="uh-sh"><h3>{words.others()}</h3></div>
    <div class="uh-box">
        {#if orbit}
            <YouRow
                icon={IconUserCircle}
                title={words.yourPage()}
                hint={words.yourPageHint()}
                testId="youPage"
                on:click={() => openOrbitPage("/admin/you")}
            />
            <YouRow
                icon={IconEye}
                title={words.whoSeesYou()}
                hint={glance ? words.seenBy[glance.shareRoom]() : ""}
                under
                testId="youSharing"
                on:click={() => openOrbitPage("/admin/sharing")}
            />
        {/if}
        {#if $inviteUserActivated}
            <YouRow
                icon={IconUserPlus}
                title={words.invite()}
                testId="youInvite"
                on:click={() => homeSheetStore.set({ kind: "invite" })}
            />
        {/if}
        {#if desk}
            <YouRow
                icon={IconArmchair}
                title={words.desk()}
                hint={desk.inside ? words.deskHere() : ""}
                testId="youDesk"
                on:click={toDesk}
            />
            <YouRow icon={IconArmchair} title={words.noDesk()} testId="youDeskBack" on:click={giveDeskBack} />
        {/if}
    </div>

    {#if $userIsConnected}
        <div class="uh-sh"><h3>{words.yourAi()}</h3></div>
        <div class="uh-box">
            <YouRow
                icon={IconBolt}
                title={words.usage()}
                hint={words.usageHint()}
                testId="youUsage"
                on:click={() => inChats(() => openUsagePage())}
            />
            <YouRow
                icon={IconApps}
                title={words.apps()}
                hint={glance ? sayApps($LL, glance) : ""}
                testId="youApps"
                on:click={() => inChats(openAppsPage)}
            />
            {#if orbit}
                <YouRow
                    icon={IconKey}
                    title={words.aiKeys()}
                    hint={glance ? sayKeys($LL, glance) : ""}
                    testId="youKeys"
                    on:click={() => openOrbitPage("/admin/you/ai-keys")}
                />
            {/if}
        </div>
    {/if}

    <div class="uh-sh"><h3>{words.device()}</h3></div>
    <div class="uh-box">
        {#if canShowNotifications}
            <YouRow
                icon={IconBell}
                title={words.notifications()}
                hint={$LL.notification.push.menu[$thisDeviceStateStore]()}
                testId="notifications-menu-row"
                on:click={() => showSettingsPage("notifications")}
            />
        {/if}
        <YouRow
            icon={IconLanguage}
            title={words.language()}
            hint={languageName($locale)}
            testId="youLanguage"
            on:click={pickLanguage}
        />
        {#if $canInstallStore}
            <YouRow
                icon={IconDownload}
                title={$chatSheetLayoutStore ? words.install() : words.installComputer()}
                testId="youInstall"
                on:click={() => {
                    toTheMap();
                    void installApp.install("menu");
                }}
            />
        {/if}
        <YouRow icon={IconSettings} title={words.allSettings()} testId="youSettings" on:click={settings} />
    </div>

    {#if orbit && (run.length > 0 || $myPlacesStore.places?.staff)}
        <div class="uh-sh"><h3>{words.run()}</h3></div>
        <div class="uh-box">
            {#each run as universe (universe.id)}<UniverseRow {universe} />{/each}
            {#if $myPlacesStore.places?.staff}
                <YouRow
                    icon={IconPlanet}
                    title={words.runUniverse()}
                    hint={words.runUniverseHint()}
                    testId="youStaff"
                    on:click={() => openOrbitPage("/admin")}
                />
            {/if}
        </div>
    {/if}

    {#if $gameSceneIsLoadedStore}
        <!-- What the room itself adds: its script's buttons, and on a small screen what goes with the people around. -->
        <div class="uh-if-any" data-testid="youHere">
            <div class="uh-sh"><h3>{words.here()}</h3></div>
            <div class="here-rows uh-any">
                <ExternalComponents zone="menuTop" />
                {#if controlsHere}<ContextualMenuItems />{/if}
                <AdditionalMenuItems menu="profileMenu" />
                {#each $additionalRightButtonsMenu as button (button.id)}
                    <svelte:component this={button.component} {...button.props} />
                {/each}
            </div>
        </div>
    {/if}

    <div class="uh-box last">
        {#if canReportProblem()}
            <YouRow icon={IconBug} title={words.report()} testId="youReport" on:click={() => reportProblem(toTheMap)} />
        {/if}
        {#if ENABLE_OPENID && $userIsConnected}
            <button
                type="button"
                class="uh-row k uh-red"
                data-testid="youLogOut"
                on:click={() => homeSheetStore.set({ kind: "logOut" })}
            >
                <IconLogout font-size="22" aria-hidden="true" />
                <span class="uh-t1">{words.logout()}</span>
            </button>
        {/if}
    </div>
</div>

<style>
    /* Where you are, close up at the start side, with you in front of it. */
    .head {
        position: relative;
        display: flex;
        align-items: center;
        gap: 14px;
        height: 178px;
        padding: 0 14px 16px 26px;
        overflow: hidden;
    }
    :global([dir="rtl"]) .head {
        padding: 0 26px 16px 14px;
    }
    .head-picture {
        position: absolute;
        inset: 0;
    }
    .head::after {
        content: "";
        position: absolute;
        inset: 0;
        background: linear-gradient(rgba(20, 18, 30, 0) 35%, #1a1728 96%),
            linear-gradient(90deg, transparent 18%, rgba(20, 18, 30, 0.9) 62%);
        pointer-events: none;
    }
    :global([dir="rtl"]) .head::after {
        background: linear-gradient(rgba(20, 18, 30, 0) 35%, #1a1728 96%),
            linear-gradient(270deg, transparent 18%, rgba(20, 18, 30, 0.9) 62%);
    }
    .head-me {
        position: relative;
        z-index: 1;
        display: flex;
        flex: none;
        align-items: flex-end;
        filter: drop-shadow(0 3px 0 rgba(0, 0, 0, 0.25));
    }
    .head-me :global(img) {
        image-rendering: pixelated;
        object-fit: contain;
    }
    .head-name {
        position: relative;
        z-index: 1;
    }
    .head-name h2 {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        overflow: hidden;
        overflow-wrap: anywhere;
        white-space: normal;
        font-size: clamp(20px, 6.4vw, 25px);
        line-height: 1.15;
    }
    .head-name p {
        margin-top: 4px;
        font-size: 13.5px;
    }
    :global(.uh) .head .uh-ib {
        position: relative;
        z-index: 1;
        background: rgba(20, 18, 30, 0.82);
        box-shadow: 0 0 0 1px var(--uh-edge);
    }
    .looks {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 10px;
        padding: 10px 16px 12px;
    }
    :global(.uh) .looks button {
        display: grid;
        justify-items: center;
        align-content: space-between;
        height: 100px;
        padding: 10px 2px 11px;
        border-radius: 20px;
        background: rgba(255, 255, 255, 0.05);
        box-shadow: 0 0 0 1px var(--uh-line) inset;
        font-size: 13px;
        font-weight: 600;
        text-align: center;
    }
    .look {
        display: flex;
        align-items: center;
        justify-content: center;
        height: 50px;
    }
    .look :global(img) {
        image-rendering: pixelated;
        object-fit: contain;
    }
    .devices {
        gap: 6px;
        color: #c4b5fd;
    }
    @media (hover: hover) {
        :global(.uh) .looks button:hover {
            background: rgba(255, 255, 255, 0.1);
        }
    }
    .status {
        flex: none;
        width: 12px;
        height: 12px;
        margin: 0 5px;
        border-radius: 6px;
        background: var(--mood);
        box-shadow: 0 0 9px -1px var(--mood);
    }
    .end {
        font-size: 13px;
    }
    .notice {
        background: rgba(233, 199, 76, 0.16);
        color: #e9c74c;
    }
    .notice.key {
        background: rgba(240, 138, 112, 0.18);
        color: #f08a70;
    }
    .yours {
        margin-top: 14px;
    }
    .violet {
        color: #a78bfa;
    }
    .teal {
        color: #2dd4bf;
    }
    .gold {
        color: #e9c74c;
    }
    .here-rows {
        padding: 0 8px;
    }
    .last {
        margin-top: 16px;
    }
</style>
