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
        {#if !address}<small data-testid="addAppLinkHelp">{text.linkHelp()}</small>{/if}
        <small>{text.publicLink()}</small>
        {#if !address}<p class="warn" data-testid="addAppWarning">⚠ {text.warning()}</p>{/if}
        {#if address}
            <strong dir="ltr">{site}</strong>
            <span dir="ltr">{address}</span>
            <label>
                {text.name()}
                <input bind:value={name} maxlength="60" placeholder={site} disabled={busy} data-testid="addAppName" />
            </label>
            <label>
                {text.howTitle()}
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
    label {
        gap: 6px;
        font-size: 13px;
        font-weight: 600;
        color: rgba(244, 242, 250, 0.82);
    }
    small {
        font-size: 12.5px;
        color: rgba(244, 242, 250, 0.56);
    }
    /* The page's global form styles paint fields white, and the sheet's words are white: set both here */
    input,
    select {
        width: 100%;
        min-width: 0;
        height: 44px;
        box-sizing: border-box;
        margin: 0;
        padding: 0 12px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 12px;
        background-color: rgba(255, 255, 255, 0.04);
        font: inherit;
        font-weight: 400;
        font-size: 14px;
        color: #fff;
    }
    select {
        padding-right: 40px;
    }
    option {
        background-color: #1e1c2e;
        color: #fff;
    }
    input::placeholder {
        color: rgba(244, 242, 250, 0.4);
    }
    input:focus,
    select:focus {
        outline: none;
        box-shadow: none;
        border-color: rgba(167, 139, 250, 0.7);
    }
    p {
        margin: 6px 0;
    }
    .warn {
        padding: 9px 11px;
        border-radius: 10px;
        background: #2b2416;
        font-size: 12.5px;
        line-height: 1.4;
        color: #f0c97a;
    }
</style>
