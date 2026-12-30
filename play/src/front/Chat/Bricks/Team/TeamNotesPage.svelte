<script lang="ts">
    import { onMount } from "svelte";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import PanelHeader from "../../../Components/MapEditor/EditMode/PanelHeader.svelte";
    import { botMemoryList, sayItem } from "../BotMemory";
    import { teamNotes } from "./TeamNotes";
    import { IconFileText } from "@wa-icons";
    import "./team.css";

    export let brickId: string;
    export let name: string;
    export let onBack: () => void;
    export let onRemoved: () => void;
    const notes = teamNotes(brickId);
    // The personal list uses the signed-in person's existing memory route. Never include it in a team action.
    const memory = botMemoryList(brickId);
    const { items } = memory;
    onMount(() => {
        void memory.load();
    });
    $: t = $LL.chat.brick.team;
    $: if ($notes.removed) onRemoved();

    function date(iso: string, language: string) {
        return new Date(iso).toLocaleDateString(language === "en-US" ? "en-GB" : language, {
            day: "numeric",
            month: "long",
        });
    }
</script>

<div class="bkt flex h-full min-h-0 flex-col" data-testid="teamNotes">
    <PanelHeader title={t.knows()} subtitle={name} {onBack} backLabel={name} canHide={false} />
    <div class="bkt-scroll">
        {#if $notes.failed}
            <p class="bkt-note bkt-bad" role="alert">{t.loadFailed()}</p>
            <button class="bkt-link" type="button" on:click={notes.refresh}>{$LL.chat.brick.tryAgain()}</button>
        {:else if $notes.data}
            {#if $notes.data.part === "runs"}
                {#each $notes.data.suggestions as suggestion (suggestion.id)}
                    <div class="bkt-card" data-testid="teamSuggestion">
                        <small>{t.suggests({ name: suggestion.by })}</small>
                        <strong class="bkt-words" dir="auto">{suggestion.text}</strong>
                        <div class="bkt-actions">
                            <button
                                class="bkt-pill bkt-yes"
                                type="button"
                                disabled={$notes.busy}
                                on:click={() =>
                                    notes.submit({ action: "accept", id: suggestion.id, text: suggestion.text })}
                                >{t.saveTeam()}</button
                            >
                            <button
                                class="bkt-pill"
                                type="button"
                                disabled={$notes.busy}
                                on:click={() =>
                                    notes.submit({ action: "decline", id: suggestion.id, text: suggestion.text })}
                                >{t.noThanks()}</button
                            >
                        </div>
                    </div>
                {/each}
            {/if}
            <h3 class="bkt-cap">{t.notesAll()}</h3>
            {#each $notes.data.notes as note (note.id)}
                <div class="bkt-entry" data-testid="teamSavedNote">
                    <IconFileText font-size="20" />
                    <div>
                        <div class="bkt-words" dir="auto">{note.text}</div>
                        <span>{t.noteBy({ name: note.by, date: date(note.at, $locale) })}</span>
                    </div>
                </div>
            {/each}
            <h3 class="bkt-cap">{t.aboutYou()}</h3>
            {#each $items as item (item.id)}
                <div class="bkt-entry">
                    <IconFileText font-size="20" />
                    <div>
                        <div dir="auto">{sayItem(item, $LL, $locale).text}</div>
                        <span>{t.ownChat()}</span>
                    </div>
                </div>
            {/each}
        {/if}
    </div>
</div>
