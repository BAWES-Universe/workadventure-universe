<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { countLocaleStore } from "../../../Home/Digits";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import type { HomePerson } from "../../../Home/People";
    import { askedToChatStore, takeBackQuestion } from "../../../Home/Requests";
    import Face from "../Face.svelte";
    import HomeSheet from "../HomeSheet.svelte";
    import { IconArrowBackUp, IconDots, IconHourglass } from "@wa-icons";

    /** Someone you asked to chat: the one message they got, and nothing more to write until they answer. */
    export let person: HomePerson;

    let busy = false;
    $: words = $LL.home.ask;
    $: asked = $askedToChatStore.get(person.uuid);
    $: at = asked ? new Date(asked.at) : undefined;
    $: day = at?.toLocaleDateString($countLocaleStore, { weekday: "long", day: "numeric", month: "long" });
    $: time = at?.toLocaleTimeString($countLocaleStore, { hour: "numeric", minute: "2-digit" });

    async function takeBack() {
        if (busy) return;
        busy = true;
        await takeBackQuestion(person).finally(() => (busy = false));
        homeSheetStore.back();
    }
</script>

<HomeSheet label={person.name} page>
    <svelte:fragment slot="title">
        <Face {person} />
        <span class="uh-grow">
            <span class="uh-t1">{person.name}</span>
            <span class="uh-t2">{words.notYet()}</span>
        </span>
    </svelte:fragment>
    <button
        slot="head"
        type="button"
        class="uh-ib"
        aria-label={$LL.home.people.about({ name: person.name })}
        on:click={() => homeSheetStore.open({ kind: "personMore", person })}
    >
        <IconDots font-size="20" />
    </button>
    <div class="uh-scroll sent-side">
        {#if asked}
            <span class="day">{day}</span>
            <div class="sent">
                <p dir="auto">{asked.text}</p>
                <time datetime={asked.at}>{time}</time>
            </div>
            <button type="button" class="take" disabled={busy} data-testid="askTakeBack" on:click={takeBack}>
                <IconArrowBackUp font-size="17" class="rtl:-scale-x-100" />{words.takeBack()}
            </button>
        {/if}
    </div>
    <p class="waiting" data-testid="askWaiting">
        <IconHourglass font-size="20" /><span>{words.wait({ name: person.name })}</span>
    </p>
</HomeSheet>

<style>
    .sent-side {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        justify-content: flex-end;
        min-height: 260px;
        padding: 16px 14px;
    }
    .day {
        align-self: center;
        margin-bottom: 14px;
        padding: 4px 12px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.06);
        color: var(--uh-mut);
        font-size: 13px;
    }
    .sent {
        max-width: 82%;
        padding: 10px 13px 8px;
        border-radius: 20px;
        border-end-end-radius: 6px;
        background: #1f4a78;
    }
    .sent p {
        overflow-wrap: anywhere;
        line-height: 1.4;
        white-space: pre-line;
    }
    .sent time {
        display: block;
        margin-top: 2px;
        color: rgba(255, 255, 255, 0.86);
        font-size: 11.5px;
        text-align: end;
    }
    :global(.uh) .take {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 44px;
        padding: 0 6px;
        color: #c4b5fd;
        font-size: 13.5px;
        font-weight: 600;
    }
    :global(.uh) .waiting {
        display: flex;
        flex: none;
        align-items: center;
        justify-content: center;
        gap: 10px;
        min-height: 52px;
        margin: 0 14px max(16px, env(safe-area-inset-bottom));
        padding: 8px 16px;
        border-radius: 26px;
        background: rgba(255, 255, 255, 0.06);
        color: rgba(255, 255, 255, 0.8);
        font-size: 14.5px;
    }
</style>
