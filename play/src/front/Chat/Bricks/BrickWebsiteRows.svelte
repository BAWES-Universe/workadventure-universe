<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import PageGroup from "../../external-modules/bots/components/page/PageGroup.svelte";
    import { openUsagePage } from "./OpenUsage";
    import { brickWebsite, chatsBrief, websiteBrief } from "./Website";
    import { IconChartBar, IconMessage, IconWorld } from "@wa-icons";

    /**
     * "Website" and "Visitors' chats" on a Brick's own page (item 73), after Companion. Each opens a screen of its own.
     * While the owner's Universe AI replies are used up and visitors' answers count against them, a "Usage" row says so
     * too and opens the person's Usage page.
     */
    export let botId: string;
    export let name: string;
    /** The Brick's switch as the page shows it now: off hides the bubble, whatever was read before it was tapped. */
    export let enabled: boolean;
    export let onOpenWebsite: () => void;
    export let onOpenChats: () => void;

    const website = brickWebsite(botId);
    const { data } = website;

    $: view = $data.view && {
        ...$data.view,
        problem: !enabled ? ("off" as const) : $data.view.problem === "off" ? null : $data.view.problem,
    };

    onMount(() => {
        website.load().catch((error) => console.error(error));
    });
</script>

<!-- An Orbit that has no website Brick yet shows neither row -->
{#if $data.state !== "hidden"}
    <PageGroup
        id="website"
        icon={IconWorld}
        title={$LL.chat.brick.website.title()}
        brief={websiteBrief($data.state, view, name, $LL)}
        link
        onToggle={onOpenWebsite}
    />
    <PageGroup
        id="visitors"
        icon={IconMessage}
        title={$LL.chat.brick.website.chatsTitle()}
        brief={chatsBrief($data.state, $data.view, $LL)}
        link
        onToggle={onOpenChats}
    />
    {#if $data.view?.allowance.out && $data.view.payer === "universe-ai"}
        <PageGroup
            id="website-usage"
            icon={IconChartBar}
            title={$LL.chat.brick.website.usageRow()}
            brief={$LL.chat.brick.website.usageUsedUp()}
            link
            onToggle={() => openUsagePage()}
        />
    {/if}
{/if}
