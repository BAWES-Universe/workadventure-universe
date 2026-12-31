<script lang="ts">
    // "Who can use it" for an App of the Brick itself (page-who.jpg): the people who manage the Brick, as new and changed
    // actions start, or everyone there. Each choice acts on the list as it was when the sheet opened.
    import LL from "../../../../i18n/i18n-svelte";
    import AppSheet from "../../../Chat/Bricks/Apps/AppSheet.svelte";
    import { refusalWords } from "../../../Chat/Bricks/Apps/AppWords";
    import { closeToManagers, confirmAllTools } from "../stores/BotToolsStore";
    import { openRows, type ServerTools } from "../toolsModel";
    import { IconCheck } from "@wa-icons";

    export let botId: string;
    export let botName: string;
    export let serverId: string;
    export let appName: string;
    /** The room, when it is known */
    export let place: string | undefined = undefined;
    export let data: ServerTools;
    export let onClose: () => void;
    export let onOpened: () => void;

    $: words = $LL.chat.brick.apps.control;
    // What the person is looking at: a list that moved since is not opened (Orbit says so)
    const seen = data.policyRevision;
    // Neither is ticked while only some of it is open
    $: managersOnly = data.tools.every((tool) => tool.state !== "confirmed");
    $: everyoneOn = data.tools.every((tool) => tool.state === "confirmed");
    $: rows = openRows(data);
    $: hint =
        rows.join() === "looksUp,makesNew"
            ? words.openLookMake()
            : rows.join() === "looksUp"
            ? words.openLook()
            : rows.length === 0
            ? words.openAsks()
            : words.openRows({ rows: rows.map((row) => words.rows[row]()).join(", ") });

    let saving = false;
    let failed = "";

    function close() {
        if (!saving) onClose();
    }

    let chosen: "managers" | "everyone" = "everyone";

    async function choose(who: "managers" | "everyone") {
        if (saving) return;
        // Chosen as it is already: nothing to change
        if (who === "managers" ? managersOnly : everyoneOn) return onClose();
        saving = true;
        chosen = who;
        failed = "";
        const done =
            who === "managers" ? closeToManagers(botId, serverId, seen) : confirmAllTools(botId, serverId, false, seen);
        await done
            .then(onOpened)
            .catch((error) => {
                console.warn("Could not change who can use the App", error);
                failed = refusalWords(error, $LL.chat.brick.apps.mapBot.failed());
            })
            .finally(() => (saving = false));
    }
</script>

<AppSheet
    title={words.who()}
    sub={words.whoSheetSub({ app: appName, brick: botName })}
    onClose={close}
    closeLabel={$LL.chat.brick.apps.mapForm.close()}
    testId="app-who-sheet"
>
    <span class="wh-head">{place ? words.whoSheetHead({ app: appName, place }) : appName}</span>
    <div class="wh-card">
        <button
            type="button"
            class="wh-opt"
            aria-pressed={managersOnly}
            disabled={saving}
            data-testid="app-who-managers"
            on:click={() => choose("managers")}
        >
            <span class="wh-tx">
                <b>{words.managersOnly({ brick: botName })}</b>
                <span>{saving && chosen === "managers" ? $LL.chat.messageActions.saving() : words.newStart()}</span>
            </span>
            {#if managersOnly}<span class="wh-tick"><IconCheck font-size="18" /></span>{/if}
        </button>
        <button
            type="button"
            class="wh-opt"
            aria-pressed={everyoneOn}
            disabled={saving}
            data-testid="app-who-everyone"
            on:click={() => choose("everyone")}
        >
            <span class="wh-tx">
                <b>{words.everyoneThere()}</b>
                <span>{saving && chosen === "everyone" ? $LL.chat.messageActions.saving() : hint}</span>
            </span>
            {#if everyoneOn}<span class="wh-tick"><IconCheck font-size="18" /></span>{/if}
        </button>
    </div>
    {#if failed}<p role="alert" class="wh-bad">{failed}</p>{/if}
</AppSheet>

<style>
    .wh-head {
        font-size: 13px;
        font-weight: 600;
        color: rgba(244, 242, 250, 0.64);
    }
    .wh-card {
        display: flex;
        flex-direction: column;
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.05);
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.06);
    }
    .wh-opt {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        min-height: 56px;
        margin: 0;
        padding: 10px 14px;
        border: 0;
        background: transparent;
        font: inherit;
        color: #fff;
        text-align: start;
        cursor: pointer;
    }
    .wh-opt + .wh-opt {
        border-top: 1px solid rgba(255, 255, 255, 0.07);
    }
    .wh-opt:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: -2px;
    }
    .wh-tx {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
        gap: 2px;
    }
    .wh-tx b {
        font-size: 14px;
    }
    .wh-tx span {
        font-size: 13px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.64);
    }
    .wh-tick {
        display: grid;
        place-items: center;
        flex: none;
        color: #c9b8ff;
    }
    .wh-bad {
        margin: 0;
        font-size: 13px;
        color: #f5c451;
    }
</style>
