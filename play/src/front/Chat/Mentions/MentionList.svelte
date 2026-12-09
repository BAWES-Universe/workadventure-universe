<script lang="ts">
    import { getContext, hasContext, tick } from "svelte";
    import { readable } from "svelte/store";
    import type { Readable } from "svelte/store";
    import LL from "../../../i18n/i18n-svelte";
    import TopRowAvatar from "../Components/TopRow/TopRowAvatar.svelte";
    import { PERSON_COLOUR_CONTEXT, WOKA_BY_CHAT_ID_CONTEXT, personPicture } from "../Stores/ChatUserWokaStore";
    import type { PersonColourOf } from "../Stores/ChatUserWokaStore";
    import type { PictureStore } from "../../Stores/PictureStore";
    import { lookalikeOfBot, type MentionCandidate } from "./Mentions";

    /**
     * The list that opens above the message box when @ is typed: who in this chat can be mentioned, bots and people alike (no "Bot"
     * label), with the chat's own pictures. The box owns the keys (arrows, Enter, Tab, Esc); a tap picks.
     */
    export let candidates: MentionCandidate[];
    /** The highlighted row. */
    export let active = 0;
    /** The title above the list; none for a group chat, which is just its members. */
    export let heading: string | undefined = undefined;
    /** The small line under a person's name (a bot always says how to talk to it). */
    export let personSubline: string | undefined = undefined;
    export let onPick: (candidate: MentionCandidate) => void;
    /** Where the highlight goes when the pointer rests on a row. */
    export let onHover: (index: number) => void = () => {};
    /** The id of the list, so the box can point at the highlighted row for screen readers. */
    export let id = "mention-list";
    /** A line under the rows, for when picking was refused (a message mentions only so many people). */
    export let note: string | undefined = undefined;

    const wokaByChatId: Readable<Map<string, PictureStore>> = hasContext(WOKA_BY_CHAT_ID_CONTEXT)
        ? getContext(WOKA_BY_CHAT_ID_CONTEXT)
        : readable(new Map<string, PictureStore>());
    const colourOf: Readable<PersonColourOf> = hasContext(PERSON_COLOUR_CONTEXT)
        ? getContext(PERSON_COLOUR_CONTEXT)
        : readable(() => undefined);

    // The keys move the highlight while the focus stays in the box: the browser would not bring the row into view by itself
    async function showActiveRow(row: number) {
        await tick();
        document.getElementById(`${id}-${row}`)?.scrollIntoView?.({ block: "nearest" });
    }
    $: if (candidates.length > 0) void showActiveRow(active);

    // A tap picks without taking the focus from the box (so the keyboard stays up on a phone)
    function keepFocus(event: Event) {
        event.preventDefault();
    }
</script>

{#if candidates.length > 0}
    <div
        {id}
        role="listbox"
        aria-label={$LL.chat.mentions.listLabel()}
        class="mention-list absolute bottom-full start-0 end-0 mb-2 z-50 max-h-64 overflow-y-auto rounded-xl border border-solid border-white/10 bg-contrast p-1.5"
        data-testid="mentionList"
    >
        {#if heading}
            <div class="px-2 pb-1.5 pt-1 text-xs text-white/50" data-testid="mentionListHeading">{heading}</div>
        {/if}
        {#each candidates as candidate, index (candidate.id)}
            {@const subline = candidate.isBot
                ? $LL.chat.mentions.botSubline()
                : lookalikeOfBot(candidate, candidates)
                ? $LL.chat.mentions.notTheBot()
                : personSubline}
            <!-- svelte-ignore a11y-click-events-have-key-events -->
            <div
                id="{id}-{index}"
                role="option"
                aria-selected={index === active}
                tabindex="-1"
                class="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg p-2 {index === active
                    ? 'bg-white/10'
                    : ''}"
                data-testid="mentionOption"
                on:mousedown={keepFocus}
                on:pointerdown={keepFocus}
                on:mouseenter={() => onHover(index)}
                on:click={() => onPick(candidate)}
            >
                <TopRowAvatar
                    pictureStore={personPicture($wokaByChatId, candidate.chatId, candidate.pictureStore) ??
                        readable(undefined)}
                    name={candidate.name}
                    color={$colourOf(candidate.chatId, candidate.name)}
                    size="xs"
                    ring={false}
                />
                <span class="flex min-w-0 flex-col leading-tight">
                    <span class="truncate text-sm font-bold text-white">{candidate.name}</span>
                    {#if subline}
                        <span class="truncate text-xs text-white/60">{subline}</span>
                    {/if}
                </span>
            </div>
        {/each}
        {#if note}
            <div class="px-2 pb-1 pt-1.5 text-xs text-white/60" role="status" data-testid="mentionListNote">{note}</div>
        {/if}
    </div>
{/if}

<style>
    .mention-list {
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
    }
</style>
