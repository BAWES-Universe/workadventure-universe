<script lang="ts">
    import LL from "../../i18n/i18n-svelte";

    /**
     * Under "Paid" on a page that takes payments: the buyer may tell the seller how to reach them. Nothing is asked before
     * paying and nothing is required. Universe holds no buyer names, so this is the only way a seller can get back to a buyer.
     * Orbit's public page draws the same.
     */
    export let saved: () => { contact: string; note: string };
    export let send: (contact: string, note: string) => Promise<boolean>;

    let step: "closed" | "open" | "sending" | "sent" | "failed" = "closed";
    let contact = "";
    let note = "";
    // The seller was given something: emptying both fields is then a thing to send (it removes it)
    let given = false;
    $: empty = !contact.trim() && !note.trim() && !given;

    function open() {
        ({ contact, note } = saved());
        given = !!(contact || note);
        step = "open";
    }

    function submit() {
        if (empty || step === "sending") return;
        step = "sending";
        // With everything removed there is nothing the seller sees, so no "Sent" line: the form just closes
        const left = !!(contact.trim() || note.trim());
        send(contact.trim(), note.trim())
            .then((kept) => (step = !kept ? "failed" : left ? "sent" : "closed"))
            .catch(() => (step = "failed"));
    }
</script>

{#if step === "closed" || step === "sent"}
    {#if step === "sent"}
        <p class="pc-s" role="status" data-testid="artifactReachSent">{$LL.chat.artifacts.reachSent()}</p>
    {/if}
    <button type="button" class="pc-btn pc-open" data-testid="artifactReachOpen" on:click={open}
        >{$LL.chat.artifacts.reachOpen()}</button
    >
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
        <p class="pc-s">{$LL.chat.artifacts.reachOnly()}</p>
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
</style>
