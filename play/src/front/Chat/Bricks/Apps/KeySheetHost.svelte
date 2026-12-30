<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { closeKeyFormSheet, isActiveHost, keyFormHosts, keyFormOpen, mountHost } from "./KeyFormLink";
    import KeySheet from "./KeySheet.svelte";
    import KeyConnectSheet from "./KeyConnectSheet.svelte";
    import { listedKeyOpen, type ListedKeyAsk } from "./ListedKey";
    import { loadMyApps } from "./AppsStore";
    import { parseCatalog } from "./Connectable";
    import { answerLost } from "./Directory";

    /**
     * Draws the key sheet when a Brick's link or "Replace key" opens it (game #2044). It is mounted where such a request can
     * come from (the chat, the Apps page); when both are on screen, only the latest one draws, so the sheet is never doubled.
     */
    const me = Symbol("key-sheet-host");
    onMount(() => mountHost(me));
    $: active = isActiveHost(me, $keyFormHosts);

    /** The asks whose key went out and got no answer: the App may connect yet */
    const unanswered = new WeakSet<ListedKeyAsk>();

    function readAppsAgain() {
        loadMyApps(true).catch((error) => console.warn("Could not read the Apps again", error));
    }

    /** The person's connection to an App of Orbit's list, or null when there is none or Orbit cannot say */
    async function connectionTo(appKey: string): Promise<string | null> {
        try {
            const list = parseCatalog(await botApiService.getAppCatalog());
            return list?.find((app) => app.key === appKey)?.connectionId ?? null;
        } catch (error) {
            console.warn("Could not read Orbit's list of Apps", error);
            return null;
        }
    }

    /**
     * Sends the key. When no answer comes back Orbit may have connected the App all the same, so the lists are read again and
     * an App that is there now counts as connected. Trying again is safe: Orbit answers with the connection it already made.
     */
    async function connectKey(ask: ListedKeyAsk, secret: string): Promise<string> {
        try {
            return await botApiService.connectListedApp(ask.key, secret);
        } catch (error) {
            if (!answerLost(error)) throw error;
            unanswered.add(ask);
            readAppsAgain();
            const made = await connectionTo(ask.key);
            if (made) return made;
            throw error;
        }
    }

    function stop(ask: ListedKeyAsk) {
        if (unanswered.has(ask)) readAppsAgain();
        ask.done({ status: "stopped" });
    }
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
            connectWith={(body) => connectKey(ask, body.key)}
            onClose={() => stop(ask)}
            holdWhileSending
            onConnected={(appId, abandoned) => {
                // The sheet went away while the App answered (another ask took its place): the connection is made all the same,
                // and the ask has already been answered, so the lists are read again here
                if (abandoned) readAppsAgain();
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
