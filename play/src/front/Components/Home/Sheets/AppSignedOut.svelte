<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { countLocaleStore } from "../../../Home/Digits";
    import type { BotToolSignIn, ToolSignInLost } from "../../../Chat/Bots/BotToolSignIn";
    import { toolSignInSince } from "../../../Chat/Bots/BotToolSignIn";
    import { signInAgain } from "../../../Chat/Bots/signInAgain";
    import { refreshGlance } from "../../../Home/Glance";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import { homeToastStore } from "../../../Home/HomeToast";
    import { refreshNotices } from "../../../Home/Notices";
    import { IconCheck, IconLogin } from "@wa-icons";

    /** Apps of a Brick that are signed out: signing them in again, each in its own window. */
    export let signIn: BotToolSignIn;
    export let hint: string;

    let back = new Set<string>();
    let waiting: string | undefined;
    let failure = "";
    $: words = $LL.chat.toolSignIn;

    async function start(app: ToolSignInLost) {
        waiting = app.serverId;
        failure = "";
        const result = await signInAgain(signIn.botId, app);
        waiting = undefined;
        if (result === "blocked") failure = words.blocked();
        if (result === "noForm") failure = words.keyFormFailed();
        // Its own page or form is open for it now.
        if (result === "elsewhere") homeSheetStore.set(undefined);
        if (result !== "done") return;
        back = new Set(back).add(app.serverId);
        refreshNotices();
        refreshGlance().catch((error: unknown) => console.info("Could not count", error));
        if (signIn.lost.some(({ serverId }) => !back.has(serverId))) return;
        homeSheetStore.set(undefined);
        homeToastStore.show(words.titleBackOne({ name: app.name }));
    }
    const say = (app: ToolSignInLost, waiting: string | undefined) =>
        waiting === app.serverId
            ? words.waiting({ name: app.name })
            : app.kind === "oauth"
            ? words.reconnect({ name: app.name })
            : words.pasteKey({ name: app.name });
</script>

<div class="hint uh-mut">
    <p>{hint}</p>
    {#if failure}<p class="failure" role="alert">{failure}</p>{/if}
</div>
{#if signIn.lost.length > 1}
    <div class="uh-scroll">
        {#each signIn.lost as app (app.serverId)}
            <button
                type="button"
                class="uh-row k"
                disabled={waiting !== undefined || back.has(app.serverId)}
                data-testid="appSignIn"
                on:click={() => start(app)}
            >
                <span class="uh-grow">
                    <span class="uh-t1"
                        >{back.has(app.serverId) ? words.rowBack({ name: app.name }) : say(app, waiting)}</span
                    >
                    <span class="uh-t2"
                        >{back.has(app.serverId)
                            ? words.rowBackLine()
                            : words.rowSince({ time: toolSignInSince(app.since, $countLocaleStore) })}</span
                    >
                </span>
                <svelte:component this={back.has(app.serverId) ? IconCheck : IconLogin} font-size="20" />
            </button>
        {/each}
    </div>
{/if}
<div class="uh-foot">
    {#if signIn.lost.length === 1}
        <button
            type="button"
            class="uh-cta"
            disabled={waiting !== undefined}
            data-testid="appSignIn"
            on:click={() => start(signIn.lost[0])}
        >
            {say(signIn.lost[0], waiting)}
        </button>
    {/if}
    <button type="button" class="uh-sec" on:click={() => homeSheetStore.set(undefined)}>{$LL.home.fix.notNow()}</button>
</div>

<style>
    .hint {
        display: grid;
        gap: 6px;
        padding: 0 16px 10px;
    }
    .failure {
        color: #fca5a5;
    }
</style>
