<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import type { HomePerson } from "../../../Home/People";
    import { askToChat, hasLink, longestQuestionStore } from "../../../Home/Requests";
    import Face from "../Face.svelte";
    import HomeSheet from "../HomeSheet.svelte";

    /** The one message someone you don't know can get. Once it is sent, WaitingPage.svelte takes over. */
    export let person: HomePerson;

    let text = "";
    let busy = false;
    $: words = $LL.home.ask;
    $: link = hasLink(text);
    $: where = person.place ? $LL.home.people.in({ room: person.place.name }) : "";

    async function send() {
        const message = text.trim();
        if (message === "" || link || busy) return;
        busy = true;
        await askToChat(person, message).finally(() => (busy = false));
    }
</script>

<HomeSheet label={words.title({ name: person.name })} title={words.title({ name: person.name })}>
    <div class="uh-scroll">
        <div class="to">
            <Face {person} size="xl" />
            <div class="uh-grow">
                <span class="uh-t1">{person.name}</span>
                {#if where}<span class="uh-t2">{where}</span>{/if}
            </div>
        </div>
        <div class="message">
            <!-- svelte-ignore a11y-autofocus -->
            <textarea
                class="uh-area"
                maxlength={$longestQuestionStore}
                placeholder={words.placeholder()}
                aria-label={words.label()}
                data-testid="askText"
                autofocus
                bind:value={text}
            />
            <p class="uh-hint" class:uh-red={link} aria-live="polite" data-testid="askHint">
                {link ? words.noLinks() : words.hint({ name: person.name })}
            </p>
        </div>
    </div>
    <div class="uh-foot">
        <button
            type="button"
            class="uh-cta"
            disabled={busy || link || text.trim() === ""}
            aria-busy={busy}
            data-testid="askSend"
            on:click={send}
        >
            {#if busy}<span class="uh-spin" />{/if}{words.send()}
        </button>
    </div>
</HomeSheet>

<style>
    .to {
        display: flex;
        align-items: center;
        gap: 14px;
        padding: 6px 16px 14px;
    }
    .message {
        padding: 0 16px;
    }
    .message .uh-hint {
        margin-top: 12px;
    }
</style>
