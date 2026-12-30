<script lang="ts">
    // Where the status pill shows (decision 36): anywhere in Universe, for the person's own Bricks only. It says nothing
    // where the job is already on screen: the chat list's row says it, and a Brick's own chat has its bar.
    import { onDestroy, onMount } from "svelte";
    import { fly } from "svelte/transition";
    import LL from "../../../../i18n/i18n-svelte";
    import { chatVisibilityStore } from "../../../Stores/ChatStore";
    import { windowSize } from "../../../Stores/CoWebsiteStore";
    import { mapEditorToolbarInUseStore } from "../../../Stores/MapEditorStore";
    import { mobileLayoutStore } from "../../../Stores/MobileLayoutStore";
    import { liveBroadcastStore } from "../../../Stores/MegaphoneStore";
    import { requestedScreenSharingState } from "../../../Stores/ScreenSharingStore";
    import { chatFloatInsetStore, chatSidebarWidthStore } from "../../ChatSidebarWidthStore";
    import { chatSheetLayoutStore } from "../../ChatSheetStore";
    import { bricksPageOpenStore, findGroupOpenStore, navChat } from "../../Stores/ChatStore";
    import { selectedRoomStore } from "../../Stores/SelectRoomStore";
    import { openBrickChat } from "../BrickChat";
    import { brickPicture, myBricksStore } from "../MyBricksStore";
    import { botCallStore, callBarInChatStore } from "../Call/CallStore";
    import { brickComputers } from "./BrickComputerStore";
    import { brickScreenStore } from "./BrickScreenStore";
    import JobPill from "./JobPill.svelte";
    import { pillFor, pillWords } from "./JobPill";
    import { jobBarsInChat, screenShared } from "./JobOnScreen";
    import { holdEnding, jobEndedStore, watchMyBrickJobs } from "./JobWatch";
    import { askToEnd } from "./OpenComputerJobs";

    let stop: (() => void) | undefined;
    onMount(() => {
        stop = watchMyBrickJobs();
    });
    onDestroy(() => stop?.());

    $: screenShared.set($requestedScreenSharingState);

    // The list of chats is on screen (not a page that takes its place): its row says it
    $: inList =
        $chatVisibilityStore &&
        $navChat.key === "chat" &&
        !$selectedRoomStore &&
        !$bricksPageOpenStore &&
        !$findGroupOpenStore;
    $: saidElsewhere = new Set(
        $chatVisibilityStore ? [...$jobBarsInChat.keys(), ...($brickScreenStore ? [$brickScreenStore.id] : [])] : []
    );
    $: pill = inList
        ? undefined
        : pillFor(
              ($myBricksStore ?? []).map((brick) => brick.id),
              $brickComputers,
              $jobEndedStore,
              saidElsewhere
          );
    $: brick = pill ? $myBricksStore?.find((each) => each.id === pill?.brickId) : undefined;
    $: words =
        pill && brick ? pillWords($LL, pill, brick.name, $brickComputers.get(brick.id), $screenShared) : undefined;

    const MARGIN = 16;
    const WIDTH = 380;
    /** Below this there is no room beside the chat for the pill. */
    const MIN_WIDTH = 220;
    $: phone = $windowSize.width < 768;
    // On a phone, held either way, editing a room has the whole top
    $: editorHasTop = (phone || $mobileLayoutStore) && $mapEditorToolbarInUseStore;
    // Beside the chat when the chat is a side panel, never over it
    $: start =
        $chatVisibilityStore && !$chatSheetLayoutStore
            ? $chatSidebarWidthStore + $chatFloatInsetStore + MARGIN
            : MARGIN;
    $: room = Math.min(WIDTH, $windowSize.width - start - MARGIN);
    // Under the other bars that sit at the top: a live broadcast's, and a call's while it floats
    $: under = $liveBroadcastStore || ($botCallStore && !($callBarInChatStore && $chatVisibilityStore)) ? 68 : 0;
    $: style = phone
        ? `top: calc(${12 + under}px + env(safe-area-inset-top)); left: 8px; right: 8px;`
        : `top: ${80 + under}px; inset-inline-start: ${start}px; width: ${room}px;`;

    $: shown = !!pill && !!brick && !!words && !editorHasTop && (phone || room >= MIN_WIDTH);
    // "Done" and "Didn't work" get their whole time on the pill. One whose job is on screen elsewhere counts as seen
    $: holdEnding(
        !!$jobEndedStore &&
            !saidElsewhere.has($jobEndedStore.brickId) &&
            !(shown && pill?.kind === $jobEndedStore.how && pill.brickId === $jobEndedStore.brickId)
    );

    function open(brickId: string) {
        openBrickChat(brickId).catch((error) => console.error(error));
    }
</script>

<!-- Below the Settings window (900), someone calling (700), and the install card and toasts (650) -->
{#if shown && pill && brick && words}
    <div class="fixed z-[640] pointer-events-auto" {style} transition:fly={{ y: -12, duration: 180 }}>
        <JobPill
            kind={pill.kind}
            name={brick.name}
            picture={brickPicture(brick.characterTextureId)}
            head={words.head}
            line={words.line}
            action={pill.kind === "working"
                ? $LL.chat.brickJob.stop()
                : pill.kind === "needs-you"
                ? $LL.chat.brickJob.open()
                : undefined}
            onAction={() => {
                if (!brick || !pill) return;
                if (pill.kind === "needs-you") open(brick.id);
                else void askToEnd(brick, { stop: true, askOne: true });
            }}
            onOpen={() => brick && open(brick.id)}
        />
    </div>
{/if}
