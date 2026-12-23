<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { closeKeyFormSheet, isActiveHost, keyFormHosts, keyFormOpen, mountHost } from "./KeyFormLink";
    import KeySheet from "./KeySheet.svelte";
    import KeyConnectSheet from "./KeyConnectSheet.svelte";
    import { listedKeyOpen } from "./ListedKey";

    /**
     * Draws the key sheet when a Brick's link or "Replace key" opens it (game #2044). It is mounted where such a request can
     * come from (the chat, the Apps page); when both are on screen, only the latest one draws, so the sheet is never doubled.
     */
    const me = Symbol("key-sheet-host");
    onMount(() => mountHost(me));
    $: active = isActiveHost(me, $keyFormHosts);
</script>

{#if $listedKeyOpen && active}
    {#key $listedKeyOpen}
        <!-- An App of Orbit's list that takes each person's own key: it is kept on their connection, so the sheet says so -->
        <KeyConnectSheet
            appName={$listedKeyOpen.name}
            appKey={$listedKeyOpen.key}
            fields={[
                {
                    name: "key",
                    label: $LL.chat.brick.apps.directory.apiKey(),
                    secret: true,
                    required: true,
                    hint: null,
                },
            ]}
            guideUrl={null}
            safeLine={$LL.chat.brick.apps.directory.listedKeySafe({ app: $listedKeyOpen.name })}
            connectWith={(body) => botApiService.connectListedApp($listedKeyOpen?.key ?? "", body.key)}
            onClose={() => $listedKeyOpen?.done({ status: "stopped" })}
            onConnected={(appId) => $listedKeyOpen?.done({ status: "connected", appId })}
            onSetupNeeded={() => $listedKeyOpen?.done({ status: "failed" })}
        />
    {/key}
{/if}

{#if $keyFormOpen && active}
    {#key $keyFormOpen}
        <KeySheet formId={$keyFormOpen} onClose={closeKeyFormSheet} />
    {/key}
{/if}
