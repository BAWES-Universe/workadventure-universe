<script lang="ts">
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { closeBrickCard, closedBrickCards } from "../ClosedBrickCards";
    import type { TeamCard } from "./TeamCard";
    import type { teamNotes } from "./TeamNotes";
    import "./team.css";

    export let messageId: string;
    export let card: Extract<TeamCard, { kind: "note" }>;
    export let notes: ReturnType<typeof teamNotes>;
    export let team: boolean;
    $: key = "team-note:" + messageId;
    $: t = $LL.chat.brick.team;
    $: runs = $notes.data?.part === "runs";
    $: runners = new Intl.ListFormat($locale, { type: "disjunction" }).format($notes.data?.runners ?? []);

    async function submit() {
        const tapped = key;
        if (await notes.submit({ action: runs ? "save" : "suggest", text: card.text, confirmed: true }))
            closeBrickCard(tapped);
    }
</script>

{#if !$closedBrickCards.has(key)}
    {#if $notes.data}
        <div class="bkt-card" data-testid="teamNoteConfirm">
            {#if !team}<small>{t.onlyWords()}</small>{/if}
            <strong>{runs ? t.saveTeam() : t.suggestTeam()}</strong>
            <div class="bkt-exact" dir="auto">{card.text}</div>
            {#if !team && !runs && runners}<p class="bkt-note">{t.savesIt({ names: runners })}</p>{/if}
            <div class="bkt-actions">
                <button type="button" class="bkt-pill bkt-yes" disabled={$notes.busy} on:click={submit}
                    >{runs ? t.saveTeam() : t.suggestIt()}</button
                >
                <button type="button" class="bkt-pill" disabled={$notes.busy} on:click={() => closeBrickCard(key)}
                    >{team ? t.noThanks() : t.justMe()}</button
                >
            </div>
        </div>
    {:else if $notes.failed}
        <button type="button" class="bkt-link" on:click={notes.refresh}>{$LL.chat.brick.tryAgain()}</button>
    {/if}
{/if}
