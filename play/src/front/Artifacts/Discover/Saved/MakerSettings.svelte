<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { makerSettings, type Profile } from "./api";

    export let preview: () => void;
    $: w = savedWords($locale);
    let profile: Profile | null | undefined;
    let handle = "",
        name = "",
        bio = "";
    let busy = false;
    let error: "failed" | "notSaved" | "handleUnavailable" | undefined;
    $: changed = !profile || handle !== profile.handle || name !== profile.name || bio !== profile.bio;
    $: valid = !!name.trim() && !!handle.trim();

    function showProfile(result: Profile | null) {
        profile = result;
        if (result) ({ name, bio, handle } = result);
    }
    async function update(action: "me" | "disable" | "save" | "enable") {
        if (busy) return;
        busy = true;
        error = undefined;
        try {
            const result = await makerSettings(
                action === "save" || action === "enable"
                    ? {
                          action: "save",
                          handle: handle.trim(),
                          name: name.trim(),
                          bio: bio.trim(),
                          enabled: action === "enable" || profile?.enabled === true,
                      }
                    : { action }
            );
            showProfile(result);
        } catch (reason) {
            error =
                action === "me"
                    ? "failed"
                    : [400, 409].includes((reason as { status?: number })?.status ?? 0)
                    ? "handleUnavailable"
                    : "notSaved";
        } finally {
            // eslint-disable-next-line require-atomic-updates -- Only the active request can release the form.
            busy = false;
        }
    }
    void update("me");
</script>

<div class="stack">
    <h2>{w.yourPage}</h2>
    {#if profile !== undefined}
        <p>{w.optInNote} {w.optInVisitNote}</p>
        <form class="stack box" on:submit|preventDefault={() => update("save")}>
            <label
                >{w.handle}
                <input
                    disabled={busy}
                    required
                    maxlength="39"
                    pattern="\s*[a-zA-Z0-9]+(-[a-zA-Z0-9]+)*\s*"
                    dir="ltr"
                    autocapitalize="off"
                    autocomplete="off"
                    spellcheck="false"
                    bind:value={handle}
                />
                <small>{w.handleRule}</small>
            </label>
            <label>{w.name}<input disabled={busy} dir="auto" required maxlength="100" bind:value={name} /></label>
            <label>{w.bio}<input disabled={busy} dir="auto" maxlength="280" bind:value={bio} /></label>
            <div class="buttons">
                <button type="submit" class="primary" disabled={busy || !valid || !changed}>{w.save}</button>
                <button type="button" disabled={busy || !profile || changed} on:click={preview}>{w.preview}</button>
            </div>
        </form>
        {#if profile?.enabled}
            <button type="button" on:click={() => update("disable")} class="danger" disabled={busy}>{w.optOut}</button>
        {:else}
            <button type="button" on:click={() => update("enable")} disabled={busy || !valid}>{w.optIn}</button>
        {/if}
    {:else if !error}
        <progress aria-label={w.yourPage} />
    {/if}
    {#if error}
        <p role="alert">{w[error]}</p>
        {#if !profile && error === "failed"}<button type="button" on:click={() => update("me")}>{w.retry}</button>{/if}
    {/if}
</div>
