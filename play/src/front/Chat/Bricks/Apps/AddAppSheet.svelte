<script lang="ts">
    import { onDestroy, onMount, tick } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { publicAppAddress } from "../Brick";
    import AppSheet from "./AppSheet.svelte";
    import { appPayer } from "./AppPayer";
    import { checkApp } from "./CheckApp";

    // Even a paste makes no request. Orbit owns discovery, approval and all credential entry.
    export let onClose: () => void;
    export let onDone: (appId: string) => void;

    $: text = $LL.chat.brick.apps.addOwn;
    let link = "";
    let name = "";
    let authType: "oauth" | "none" | "api-key" | "bearer" = "oauth";
    let linkInput: HTMLInputElement;
    let trouble = "";
    let busy = false;
    const controller = new AbortController();
    $: address = publicAppAddress(link.trim());
    $: site = address ? new URL(address).hostname : "";
    $: appName = name.trim() || site;
    onMount(() => {
        void tick().then(() => linkInput?.focus());
    });
    onDestroy(() => controller.abort());

    async function review() {
        if (busy || !address) return;
        busy = true;
        trouble = "";
        try {
            const result = await checkApp({ name: appName, address, authType }, controller.signal);
            if (controller.signal.aborted) return;
            const words = $LL.chat.brick.appCard;
            if (result.status === "connected") onDone(result.appId);
            else if (result.status === "stopped") trouble = words.signInStopped({ name: appName });
            else if (result.status === "unchecked") trouble = words.signInUnchecked({ name: appName });
            else trouble = words.signInBlocked();
        } catch {
            trouble = $LL.chat.brick.appCard.signInBlocked();
        } finally {
            // eslint-disable-next-line require-atomic-updates -- only this function sets it, and a second press returns at once
            busy = false;
        }
    }
</script>

<AppSheet
    title={text.title()}
    sub={text.checkIntro()}
    {onClose}
    testId="addAppSheet"
    closeLabel={text.close()}
    stickyButtons
>
    <div class="own-form">
        <label>
            {text.link()}
            <input
                type="url"
                dir="ltr"
                bind:this={linkInput}
                bind:value={link}
                on:input={() => (trouble = "")}
                placeholder={text.linkPlaceholder()}
                autocomplete="off"
                spellcheck={false}
                disabled={busy}
                data-testid="addAppLink"
            />
        </label>
        <small>{text.publicLink()}</small>
        {#if address}
            <strong dir="ltr">{site}</strong>
            <span dir="ltr">{address}</span>
            <label>
                {text.name()}
                <input bind:value={name} maxlength="60" placeholder={site} disabled={busy} data-testid="addAppName" />
            </label>
            <label>
                {text.sentAs()}
                <select bind:value={authType} disabled={busy} data-testid="addAppAuth">
                    <option value="oauth">{text.howOauth()}</option>
                    <option value="bearer">{text.bearer()}</option>
                    <option value="api-key">{text.apiKey()}</option>
                    <option value="none">{text.howNone()}</option>
                </select>
            </label>
            <p data-testid="appPayer">{appPayer($LL, appName, "link")}</p>
        {/if}
        {#if trouble}<p role="alert">{trouble}</p>{/if}
    </div>
    <svelte:fragment slot="buttons">
        <PageButton tall go testId="addAppReview" disabled={!address || busy} on:click={() => void review()}>
            {text.review()}
        </PageButton>
    </svelte:fragment>
</AppSheet>

<style>
    .own-form,
    label {
        display: grid;
        gap: 8px;
        min-width: 0;
        overflow-wrap: anywhere;
    }
    input,
    select {
        width: 100%;
        min-width: 0;
        border-radius: 8px;
        padding: 10px;
    }
    p {
        margin: 6px 0;
    }
</style>
