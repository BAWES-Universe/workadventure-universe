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
    $: edited = !profile || handle !== profile.handle || name !== profile.name || bio !== profile.bio;
    // Words Orbit has not shown yet are saved as they stand to show them
    $: changed = edited || profile?.enabled === false;
    $: valid = !!name.trim() && !!handle.trim();

    function showProfile(result: Profile | null) {
        profile = result;
        if (result) ({ name, bio, handle } = result);
    }
    async function update(action: "me" | "save") {
        if (busy) return;
        busy = true;
        error = undefined;
        try {
            const result = await makerSettings(
                action === "save"
                    ? {
                          action,
                          handle: handle.trim(),
                          name: name.trim(),
                          bio: bio.trim(),
                          // Every page is on. An Orbit from before that still asks.
                          enabled: true,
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
        <form class="stack box" on:submit|preventDefault={() => update("save")}>
            <label
                >{w.address}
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
                <button type="button" disabled={busy || !profile || edited} on:click={preview}>{w.preview}</button>
            </div>
        </form>
    {:else if !error}
        <progress aria-label={w.yourPage} />
    {/if}
    {#if error}
        <p role="alert">{w[error]}</p>
        {#if !profile && error === "failed"}<button type="button" on:click={() => update("me")}>{w.retry}</button>{/if}
    {/if}
</div>
