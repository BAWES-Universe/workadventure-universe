<script lang="ts">
    import LL from "../../i18n/i18n-svelte";

    /**
     * Under "Paid" on a page that takes payments: the buyer may tell the seller how to reach them. Nothing is required. Universe holds no buyer names, so this is the only way a seller can get back to a buyer.
     * Orbit's public page draws the same.
     */
    export let saved: () => { contact: string; note: string };
    export let send: (contact: string, note: string) => Promise<boolean>;
    /** Whether the seller was given anything, now or before */
    export let sent: () => boolean;
    export let remove: () => Promise<boolean>;

    let step: "closed" | "open" | "sending" | "sent" | "failed" | "ask" | "removing" | "notRemoved" | "removed" =
        "closed";
    let contact = "";
    let note = "";
    // The seller was given something: emptying both fields is then a thing to send (it removes it)
    let given = false;
    $: empty = !contact.trim() && !note.trim() && !given;
    // Asked again at every step: what was just sent or removed changes it
    $: has = step !== "sending" && sent();

    function open() {
        ({ contact, note } = saved());
        given = !!(contact || note);
        step = "open";
    }

    function submit() {
        if (empty || step === "sending") return;
        step = "sending";
        // With everything emptied this takes it back, and says so
        const left = !!(contact.trim() || note.trim());
        send(contact.trim(), note.trim())
            .then((kept) => (step = !kept ? "failed" : left ? "sent" : "removed"))
            .catch(() => (step = "failed"));
    }

    function takeBack() {
        step = "removing";
        remove()
            .then((done) => (step = done ? "removed" : "notRemoved"))
            .catch(() => (step = "notRemoved"));
    }
</script>

{#if step === "closed" || step === "sent" || step === "removed"}
    {#if step === "sent"}
        <p class="pc-s" role="status" data-testid="artifactReachSent">{$LL.chat.artifacts.reachSent()}</p>
    {:else if step === "removed"}
        <p class="pc-s" role="status" data-testid="artifactReachRemoved">
            {$LL.chat.artifacts.reachRemoved()}
            {$LL.chat.artifacts.reachSeen()}
        </p>
    {/if}
    <button type="button" class="pc-btn pc-open" data-testid="artifactReachOpen" on:click={open}
        >{$LL.chat.artifacts.reachOpen()}</button
    >
    {#if has}
        <button type="button" class="pc-link" data-testid="artifactReachRemove" on:click={() => (step = "ask")}
            >{$LL.chat.artifacts.reachRemoveWhat()}</button
        >
    {/if}
{:else if step === "ask" || step === "removing" || step === "notRemoved"}
    <div class="pc-form" data-testid="artifactReachAsk">
        <p class="pc-s pc-mid">{$LL.chat.artifacts.reachSeen()}</p>
        {#if step === "notRemoved"}
            <p class="pc-s pc-mid pc-bad" role="alert">{$LL.chat.artifacts.reachRemoveFailed()}</p>
        {/if}
        <div class="pc-row">
            <button
                type="button"
                class="pc-btn"
                disabled={step === "removing"}
                data-testid="artifactReachRemoveYes"
                on:click={takeBack}>{$LL.chat.artifacts.reachRemove()}</button
            >
            <button
                type="button"
                class="pc-btn"
                disabled={step === "removing"}
                data-testid="artifactReachKeep"
                on:click={() => (step = "closed")}>{$LL.chat.artifacts.reachKeep()}</button
            >
        </div>
    </div>
{:else}
    <form class="pc-form" data-testid="artifactReachForm" on:submit|preventDefault={submit}>
        <label class="pc-field">
            {$LL.chat.artifacts.reachContact()}
            <input
                maxlength="200"
                placeholder={$LL.chat.artifacts.reachHint()}
                data-testid="artifactReachContact"
                bind:value={contact}
            />
        </label>
        <label class="pc-field">
            {$LL.chat.artifacts.reachNote()}
            <input maxlength="500" data-testid="artifactReachNote" bind:value={note} />
        </label>
        <p class="pc-s">
            {given && !contact.trim() && !note.trim() ? $LL.chat.artifacts.reachSeen() : $LL.chat.artifacts.reachOnly()}
        </p>
        {#if step === "failed"}
            <p class="pc-s pc-bad" role="alert">{$LL.chat.artifacts.reachFailed()}</p>
        {/if}
        <button type="submit" class="pc-btn" disabled={empty || step === "sending"} data-testid="artifactReachSend"
            >{$LL.chat.artifacts.reachSend()}</button
        >
    </form>
{/if}

<style>
    .pc-form {
        display: grid;
        gap: 8px;
        width: min(300px, 100%);
        margin: 4px auto 0;
        text-align: start;
    }
    .pc-field {
        display: grid;
        gap: 4px;
        margin: 0;
        font-size: 13px;
        font-weight: 400;
        color: #b3acc7;
    }
    .pc-field input {
        box-sizing: border-box;
        width: 100%;
        min-width: 0;
        height: 44px;
        margin: 0;
        padding: 0 16px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
        font: inherit;
        font-size: 14px;
        color: #f3f1fa;
    }
    .pc-s {
        margin: 0;
        font-size: 12.5px;
        line-height: 1.4;
        color: #b3acc7;
    }
    .pc-bad {
        color: #fca5a5;
    }
    .pc-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-height: 44px;
        margin: 0;
        padding: 0 18px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
        font: inherit;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .pc-btn:disabled {
        cursor: default;
        opacity: 0.6;
    }
    .pc-open {
        justify-self: center;
    }
    .pc-mid {
        text-align: center;
    }
    .pc-row {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 8px;
    }
    .pc-link {
        display: block;
        min-height: 44px;
        margin: 0 auto;
        padding: 0 8px;
        border: 0;
        background: none;
        font: inherit;
        font-size: 13px;
        text-decoration: underline;
        color: #b3acc7;
        cursor: pointer;
    }
</style>
