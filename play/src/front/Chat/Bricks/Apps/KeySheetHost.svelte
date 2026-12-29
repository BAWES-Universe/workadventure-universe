<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { closeKeyFormSheet, isActiveHost, keyFormHosts, keyFormOpen, mountHost } from "./KeyFormLink";
    import KeySheet from "./KeySheet.svelte";
    import KeyConnectSheet from "./KeyConnectSheet.svelte";
    import { listedKeyOpen } from "./ListedKey";
    import { loadMyApps } from "./AppsStore";

    /**
     * Draws the key sheet when a Brick's link or "Replace key" opens it (game #2044). It is mounted where such a request can
     * come from (the chat, the Apps page); when both are on screen, only the latest one draws, so the sheet is never doubled.
     */
    const me = Symbol("key-sheet-host");
    onMount(() => mountHost(me));
    $: active = isActiveHost(me, $keyFormHosts);
</script>

{#if $listedKeyOpen && active}
    <!-- One sheet for each ask: what it sends and answers stays with that ask, even when the App answers after another has taken its place -->
    {#each [$listedKeyOpen] as ask (ask)}
        <!-- An App of Orbit's list that takes each person's own key: it is kept on their connection, so the sheet says so -->
        <KeyConnectSheet
            appName={ask.name}
            appKey={ask.key}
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
            safeLine={$LL.chat.brick.apps.directory.listedKeySafe({ app: ask.name })}
            connectWith={(body) => botApiService.connectListedApp(ask.key, body.key)}
            onClose={() => ask.done({ status: "stopped" })}
            holdWhileSending
            onConnected={(appId, abandoned) => {
                // The sheet went away while the App answered (another ask took its place): the connection is made all the same,
                // and the ask has already been answered, so the lists are read again here
                if (abandoned) loadMyApps(true).catch((error) => console.warn("Could not read the Apps again", error));
                ask.done({ status: "connected", appId });
            }}
            onSetupNeeded={() => ask.done({ status: "failed" })}
        />
    {/each}
{/if}

{#if $keyFormOpen && active}
    {#key $keyFormOpen}
        <KeySheet formId={$keyFormOpen} onClose={closeKeyFormSheet} />
    {/key}
{/if}
