<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import { homePeopleStore } from "../../../Home/People";
    import type { ContactRequest } from "../../../Home/Requests";
    import { acceptRequest, contactRequestsStore, ignoreRequest, refreshChatRequests } from "../../../Home/Requests";
    import Face from "../Face.svelte";
    import HomeSheet from "../HomeSheet.svelte";
    import { IconCircleCheck, IconDots, IconUserPlus } from "@wa-icons";

    /** Everyone you don't know who wants to write to you or to be friends, each with their words and your three answers. */

    onMount(() => {
        refreshChatRequests().catch((error: unknown) => console.error(error));
    });

    let accepting: string | undefined;
    $: words = $LL.home.requests;

    async function accept(request: ContactRequest) {
        accepting = request.key;
        try {
            await acceptRequest(request);
        } finally {
            accepting = undefined;
        }
    }
</script>

<HomeSheet label={words.title()} title={words.title()} page>
    <div class="uh-scroll">
        {#each $contactRequestsStore as request (request.key)}
            {@const { person, text, sharedWorld } = request}
            {@const seen = $homePeopleStore.online.find(({ uuid }) => uuid === person.uuid)}
            <article class="request" aria-label={person.name} data-testid="contactRequest">
                <button type="button" class="who" on:click={() => homeSheetStore.open({ kind: "person", person })}>
                    <Face
                        person={seen ? { ...seen, woka: person.woka.length > 0 ? person.woka : seen.woka } : person}
                        size="l"
                    />
                    <span class="uh-grow">
                        <span class="uh-t1">{person.name}</span>
                        <span class="uh-t2">
                            {sharedWorld
                                ? words.shared({ world: sharedWorld })
                                : seen?.place
                                ? $LL.home.people.in({ room: seen.place.name })
                                : $LL.home.people.stranger()}
                        </span>
                    </span>
                </button>
                <button
                    type="button"
                    class="uh-ib g"
                    aria-label={$LL.home.people.about({ name: person.name })}
                    on:click={() => homeSheetStore.open({ kind: "personMore", person, said: text })}
                >
                    <IconDots font-size="20" />
                </button>
                {#if text !== undefined}
                    <p class="words" dir="auto">{text}</p>
                {:else}
                    <p class="words friend"><IconUserPlus font-size="18" />{words.wantsFriend()}</p>
                {/if}
                <div class="answers">
                    <button
                        type="button"
                        class="uh-sec uh-red"
                        data-testid="requestBlock"
                        on:click={() => homeSheetStore.open({ kind: "block", person })}
                    >
                        {$LL.home.people.block()}
                    </button>
                    <button
                        type="button"
                        class="uh-sec"
                        data-testid="requestIgnore"
                        on:click={() => ignoreRequest(request)}
                    >
                        {words.ignore()}
                    </button>
                    <button
                        type="button"
                        class="uh-cta"
                        disabled={accepting !== undefined}
                        aria-busy={accepting === request.key}
                        data-testid="requestAccept"
                        on:click={() => accept(request)}
                    >
                        {#if accepting === request.key}<span class="uh-spin" />{/if}{words.accept()}
                    </button>
                </div>
            </article>
        {:else}
            <div class="uh-none" data-testid="noRequests">
                <IconCircleCheck font-size="36" />
                <h3 class="uh-h">{words.none()}</h3>
                <p>{words.noneHint()}</p>
            </div>
        {/each}
        {#if $contactRequestsStore.length > 0}
            <p class="uh-hint told">{words.nobodyTold()}</p>
        {/if}
    </div>
</HomeSheet>

<style>
    .request {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        margin: 0 16px 12px;
        padding: 14px;
        border-radius: 22px;
        background: rgba(255, 255, 255, 0.05);
        box-shadow: 0 0 0 1px var(--uh-line) inset;
    }
    .request .who {
        display: flex;
        flex: 1 1 0;
        align-items: center;
        gap: 12px;
        min-width: 0;
        border-radius: 14px;
    }
    .request .words {
        flex-basis: 100%;
        margin-top: 12px;
        padding: 11px 14px;
        overflow-wrap: anywhere;
        border-radius: 16px;
        border-start-start-radius: 6px;
        background: rgba(255, 255, 255, 0.08);
        line-height: 1.4;
        white-space: pre-line;
    }
    .request .words.friend {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 4px 2px;
        background: none;
        color: #c4b5fd;
    }
    .answers {
        display: grid;
        flex-basis: 100%;
        grid-template-columns: auto 1fr 1fr;
        gap: 8px;
        margin-top: 12px;
    }
    .told {
        padding: 6px 20px 20px;
        text-align: center;
    }
</style>
