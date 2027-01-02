<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import ChatTabPair from "../../Components/ChatTabPair.svelte";

    export let team: boolean;
    export let busy = false;
    export let onOwn: () => void;
    export let onTeam: () => void;
    export let sideBarWidth = 0;
    $: t = $LL.chat.brick.team;
</script>

<div class="flex items-center px-4 pt-2 pb-1">
    <ChatTabPair
        {sideBarWidth}
        second={team}
        {busy}
        onFirst={onOwn}
        onSecond={onTeam}
        firstId="brickTabOwn"
        secondId="brickTabTeam"
        groupLabel={t.whichChat()}
        testId="brickChatTabs"
    >
        <span slot="first" class="truncate">{t.justYou()}</span>
        <span slot="second" class="truncate">{t.teamChat()}</span>
    </ChatTabPair>
</div>
