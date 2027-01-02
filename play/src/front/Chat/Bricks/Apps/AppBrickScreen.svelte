<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import BotMcpServersEditor from "../../../external-modules/bots/components/BotMcpServersEditor.svelte";
    import BotToolsActionsScreen from "../../../external-modules/bots/components/BotToolsActionsScreen.svelte";
    import BotToolsServerScreen from "../../../external-modules/bots/components/BotToolsServerScreen.svelte";
    import PageNote from "../../../external-modules/bots/components/page/PageNote.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { beginBot, setServers } from "../../../external-modules/bots/stores/BotToolsStore";
    import type { BotData } from "../../../external-modules/bots/types";
    import type { Row } from "../../../external-modules/bots/toolsModel";
    import AppsShell from "./AppsShell.svelte";

    /**
     * One App's page for one of the person's Bricks (game #2001, mock approved 28 Dec 2026): the same page as the Brick's own,
     * with "Choose one by one" and "Check, edit or disconnect" under it. Opened from the Brick's row on the App's page; back goes
     * to that page.
     */
    export let botId: string;
    export let botName: string;
    export let serverId: string;
    export let appName: string;
    export let logo: string | null = null;
    /** Opened straight at "Choose one by one", at a row of it when one was tapped */
    export let start: { row?: Row } | undefined = undefined;
    export let onBack: () => void;

    $: text = $LL.chat.brick.apps;
    $: control = text.control;
    let ready = false;
    let failed = false;
    let screen: { kind: "actions"; readOnly: boolean; row?: Row } | { kind: "manage" } | undefined = start
        ? { kind: "actions", readOnly: false, row: start.row }
        : undefined;

    $: bot = { id: botId, name: botName } as BotData;
    $: pageTitle = control.appsTitle({ brick: botName });
    $: title = !screen ? pageTitle : screen.kind === "actions" ? control.oneByOneTitle() : control.manage();

    onMount(() => {
        // Claim the tools store for this Brick before asking, so another page's slow answer never takes it back
        beginBot(botId);
        botApiService
            .getBotMcpServers(botId)
            .then((servers) => {
                setServers(botId, servers);
                ready = true;
            })
            .catch((error) => {
                console.warn("Could not read the apps of a Brick", error);
                failed = true;
            });
    });
</script>

<AppsShell
    {title}
    backLabel={screen ? pageTitle : appName}
    onBack={screen ? () => (screen = undefined) : onBack}
    testId="appBrickScreen"
>
    {#if ready}
        {#if screen?.kind === "actions"}
            <BotToolsActionsScreen {bot} {serverId} row={screen.row} readOnly={screen.readOnly} />
        {:else if screen?.kind === "manage"}
            <BotMcpServersEditor {botId} {botName} {appName} onlyServerId={serverId} onRemoved={onBack} />
        {:else}
            <BotToolsServerScreen
                {bot}
                {serverId}
                {appName}
                {logo}
                onOpenActions={(readOnly, row) => (screen = { kind: "actions", readOnly, row })}
                onOpenManage={() => (screen = { kind: "manage" })}
                onGone={onBack}
            />
        {/if}
    {:else if failed}
        <PageNote>{text.loadFailed()}</PageNote>
    {:else}
        <PageNote>{text.loading()}</PageNote>
    {/if}
</AppsShell>
