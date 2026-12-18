<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { botApiService, type McpServer } from "../../../external-modules/bots/services/BotApiService";
    import { headersBody, reservedHeader } from "./AddApp";
    import AppSheet from "./AppSheet.svelte";

    export let botId: string;
    export let server: McpServer;
    export let onClose: () => void;
    export let onSaved: () => void;

    $: words = $LL.chat.brick.apps.mapBot;
    $: form = $LL.chat.brick.apps.mapForm;
    let name = server.name;
    let replacement = "";
    let scopes = "";
    let headers = Object.entries(server.headers ?? {}).map(([key, value], id) => ({ id, key, value }));
    let nextId = headers.length;
    let saving = false;
    let failed = false;
    $: reserved = reservedHeader(headers);
    $: usesKey = server.authType === "api-key" || server.authType === "bearer";
    async function save() {
        if (!name.trim() || saving || reserved !== undefined) return;
        saving = true;
        failed = false;
        try {
            // The existing secret never comes to this page. A blank field keeps it;
            // a change of address needs a new App and new credentials.
            const authConfig = usesKey
                ? replacement.trim()
                : scopes.trim()
                ? JSON.stringify({ scopes: scopes.trim() })
                : "";
            await botApiService.updateBotMcpServer(botId, server.id, {
                name: name.trim(),
                ...(authConfig ? { authConfig } : {}),
                headers: headersBody(headers) ?? {},
            });
            onSaved();
        } catch {
            failed = true;
        } finally {
            // eslint-disable-next-line require-atomic-updates
            saving = false;
        }
    }
</script>

<AppSheet
    title={words.edit()}
    sub={usesKey ? words.editHint() : server.name}
    {onClose}
    closeLabel={form.close()}
    stickyButtons
>
    <label>{form.name()}<input bind:value={name} /></label>
    <label>{words.address()}<input dir="ltr" readonly value={server.serverUrl} /></label>
    {#if usesKey}
        <label>{form.key()}<input type="password" autocomplete="new-password" bind:value={replacement} /></label>
    {:else if server.authType === "oauth"}
        <label>{words.scopes()}<input bind:value={scopes} /></label>
    {/if}
    {#each headers as header (header.id)}
        <div class="pair">
            <input aria-label={form.headerName()} placeholder={form.headerName()} bind:value={header.key} />
            <input
                aria-label={form.headerValue()}
                placeholder={form.headerValue()}
                type="password"
                autocomplete="off"
                bind:value={header.value}
            />
            <button
                type="button"
                aria-label={form.removeHeader()}
                on:click={() => (headers = headers.filter((row) => row.id !== header.id))}>×</button
            >
        </div>
    {/each}
    <PageButton on:click={() => (headers = [...headers, { id: nextId++, key: "", value: "" }])}
        >{form.addHeader()}</PageButton
    >
    {#if reserved !== undefined}<p role="alert">{form.headerReserved({ name: reserved })}</p>{/if}
    {#if failed}<p role="alert">{words.failed()}</p>{/if}
    <svelte:fragment slot="buttons">
        <PageButton tall on:click={onClose}>{form.cancel()}</PageButton>
        <PageButton tall go disabled={saving || !name.trim() || reserved !== undefined} on:click={save}
            >{words.save()}</PageButton
        >
    </svelte:fragment>
</AppSheet>

<style>
    label {
        display: grid;
        gap: 6px;
        font-size: 14px;
    }
    input,
    button {
        min-width: 0;
        padding: 10px;
        background: rgba(255, 255, 255, 0.07);
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-radius: 12px;
        color: white;
        font: inherit;
    }
    .pair {
        display: flex;
        gap: 8px;
    }
    .pair input {
        flex: 1;
    }
    p {
        color: #f5c451;
    }
</style>
