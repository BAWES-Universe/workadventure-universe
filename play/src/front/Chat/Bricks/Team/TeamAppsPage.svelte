<script lang="ts">
    import { onDestroy } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import PanelHeader from "../../../Components/MapEditor/EditMode/PanelHeader.svelte";
    import AppLogo from "../Apps/AppLogo.svelte";
    import { appsOfBrick } from "../Apps/BrickApps";
    import type { MyApp } from "../Apps/Apps";
    import { teamApps, signIntoTeamApp, postModes } from "./TeamApps";
    import "./team.css";

    export let brickId: string;
    export let name: string;
    export let appId: string | undefined = undefined;
    export let ownApps: MyApp[] | undefined = undefined;
    export let onBack: () => void;
    export let onRemoved: () => void;

    const team = teamApps(brickId);
    let adding = false;
    let search = "";
    let selected: string | undefined;
    let disconnecting: { id: string; account: string } | undefined;
    let waiting: { key: string; controller: AbortController } | undefined;
    let failed = false;
    $: t = $LL.chat.brick.team;
    $: runs = $team.data?.part === "runs";
    $: busy = !!waiting || !!$team.busy;
    $: choices = ($team.data?.available ?? []).filter((app) =>
        app.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())
    );
    $: chosen = $team.data?.available.find((app) => app.key === selected);
    $: rows = ($team.data?.apps ?? []).slice().sort((a, b) => Number(b.id === appId) - Number(a.id === appId));
    // This list comes from the viewer's own /me/apps, never another person's account or a team chat.
    $: mine = appsOfBrick(ownApps, brickId)?.filter(({ app, brick }) => app.connected && brick.enabled) ?? [];
    $: if ($team.removed) {
        waiting?.controller.abort();
        onRemoved();
    }
    $: if ($team.data && !runs) {
        waiting?.controller.abort();
        adding = false;
        selected = undefined;
        disconnecting = undefined;
    }
    $: if (waiting && rows.some((row) => row.key === waiting?.key && row.mine && !row.needsSignIn)) {
        waiting.controller.abort();
    }
    onDestroy(() => waiting?.controller.abort());

    async function connect(key: string, id?: string) {
        if (busy || !runs || waiting) return;
        const controller = new AbortController();
        waiting = { key, controller };
        failed = false;
        try {
            await signIntoTeamApp(brickId, key, id, controller.signal);
        } catch {
            if (!controller.signal.aborted) failed = true;
        } finally {
            if (waiting?.controller === controller) waiting = undefined;
            selected = undefined;
            adding = false;
            team.refresh();
        }
    }
</script>

<div class="bkt flex h-full min-h-0 flex-col" data-testid="teamApps">
    <PanelHeader title={t.appsHeading()} subtitle={name} {onBack} backLabel={name} canHide={false} />
    <div class="bkt-scroll">
        {#if $team.failed}
            <p class="bkt-note bkt-bad" role="alert">{t.loadFailed()}</p>
            <button class="bkt-link" type="button" on:click={team.refresh}>{t.tryTeamAgain()}</button>
        {:else if $team.data}
            <h3 class="bkt-cap">{t.teamAppsTitle()}</h3>
            {#if failed}<p class="bkt-note bkt-bad" role="alert">{t.failedSignIn()}</p>{/if}
            {#if waiting}<p class="bkt-note" role="status">{t.waitingSignIn()}</p>{/if}
            {#each rows as app (app.id)}
                <div class="bkt-card">
                    <div class="bkt-entry">
                        <AppLogo name={app.name} />
                        <div>
                            <strong dir="auto">{app.name}</strong>
                            {#if app.needsSignIn}
                                <span>{t.endedSignIn()}</span>
                            {:else}
                                <span
                                    ><bdi>{app.account}</bdi>{#if app.mine}
                                        · {t.signedYou()}{:else if app.signedInBy}
                                        · {t.signedName({ name: app.signedInBy })}{/if}</span
                                >
                            {/if}
                        </div>
                    </div>
                    <p class="warning">{t.teamWarning()}</p>
                    {#if runs && app.needsSignIn}
                        <button
                            type="button"
                            class="bkt-pill bkt-yes"
                            disabled={busy}
                            on:click={() => connect(app.key, app.id)}>{t.teamSignIn()}</button
                        >
                    {/if}
                    {#if app.canPost}
                        <div class="policy">
                            <strong>{t.postControl()}</strong>
                            {#if runs}
                                <div class="choices" role="group" aria-label={t.postControl()}>
                                    {#each postModes as post (post)}
                                        <button
                                            type="button"
                                            aria-pressed={app.post === post}
                                            disabled={busy || app.post === post}
                                            on:click={() => team.submit({ action: "policy", id: app.id, post })}
                                            >{t[post]()}</button
                                        >
                                    {/each}
                                </div>
                            {:else}
                                <span>{t[app.post]()}</span>
                            {/if}
                        </div>
                    {/if}
                    {#if runs && !app.needsSignIn}
                        {#if disconnecting?.id === app.id && disconnecting.account === app.account}
                            <strong>{t.confirmDisconnect({ app: app.name })}</strong>
                            <div class="bkt-actions">
                                <button
                                    type="button"
                                    class="bkt-pill"
                                    disabled={busy}
                                    on:click={() => {
                                        disconnecting = undefined;
                                        void team.submit({ action: "disconnect", id: app.id });
                                    }}>{t.teamDisconnect({ app: app.name })}</button
                                >
                                <button type="button" class="bkt-pill" on:click={() => (disconnecting = undefined)}
                                    >{t.notNow()}</button
                                >
                            </div>
                        {:else}
                            <button
                                type="button"
                                class="bkt-link"
                                disabled={busy}
                                on:click={() => (disconnecting = { id: app.id, account: app.account })}
                                >{t.teamDisconnect({ app: app.name })}</button
                            >
                        {/if}
                    {/if}
                </div>
            {/each}
            {#if runs && $team.data.available.length}
                {#if !adding}
                    <button
                        class="bkt-pill"
                        type="button"
                        disabled={busy}
                        on:click={() => {
                            adding = true;
                            search = "";
                        }}>+ {t.addTeamApp()}</button
                    >
                {:else}
                    <div class="bkt-card">
                        {#if chosen}
                            {@const key = chosen.key}
                            <strong dir="auto">{chosen.name}</strong>
                            <p class="warning">{t.teamWarning()}</p>
                            <button type="button" class="bkt-pill bkt-yes" disabled={busy} on:click={() => connect(key)}
                                >{t.teamSignIn()}</button
                            >
                        {:else}
                            <input
                                class="bkt-field"
                                type="search"
                                dir="auto"
                                aria-label={t.search()}
                                placeholder={t.search()}
                                bind:value={search}
                            />
                            <div class="providers">
                                {#each choices as app (app.key)}
                                    <button
                                        class="bkt-link"
                                        type="button"
                                        disabled={busy}
                                        on:click={() => (selected = app.key)}>{app.name}</button
                                    >
                                {/each}
                            </div>
                        {/if}
                        <button
                            class="bkt-link"
                            type="button"
                            disabled={busy}
                            on:click={() => {
                                adding = false;
                                selected = undefined;
                            }}>{t.notNow()}</button
                        >
                    </div>
                {/if}
            {/if}
            {#if mine.length}
                <h3 class="bkt-cap">{t.justYourApps()}</h3>
                {#each mine as { app } (app.id)}
                    <div class="bkt-entry">
                        <AppLogo name={app.name} />
                        <div><strong dir="auto">{app.name}</strong><span>{t.ownAppLine()}</span></div>
                    </div>
                {/each}
            {/if}
        {/if}
    </div>
</div>

<style>
    .bkt-entry {
        padding: 0 4px;
    }
    .warning {
        padding: 10px 12px;
        margin: 0;
        color: #ffce7f;
        background: #3a291e;
        font-size: 13px;
        border-radius: 13px;
    }
    .policy {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        font-size: 14px;
    }
    .choices {
        display: flex;
        align-items: stretch;
        max-width: 100%;
        padding: 3px;
        border-radius: 16px;
        background: #131020;
    }
    .choices button {
        border: 0;
        padding: 6px 10px;
        color: #d2c9e8;
        background: transparent;
        cursor: pointer;
        min-height: 40px;
        border-radius: 14px;
        font: inherit;
        font-size: 13px;
    }
    .choices button[aria-pressed="true"],
    .bkt-yes {
        background: #7745e8;
        color: white;
    }
    .providers {
        display: flex;
        flex-direction: column;
        max-height: 36vh;
        overflow-y: auto;
    }
    .providers button {
        flex: none;
    }
</style>
