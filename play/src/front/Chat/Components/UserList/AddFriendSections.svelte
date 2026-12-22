<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import type { FriendMetAnswer, FriendMetPerson } from "@workadventure/messages";
    import { LL, locale } from "../../../../i18n/i18n-svelte";
    import { friendCodeIn } from "../../../../common/FriendLink";
    import { chatInputFocusStore } from "../../../Stores/ChatStore";
    import { blackListManager } from "../../../WebRtc/BlackListManager";
    import { friendsStore, relationshipsStore } from "../../Stores/FriendsStore";
    import { runFriendAction } from "./FriendActions";
    import FriendAvatar from "./FriendAvatar.svelte";
    import { metWhen } from "./Friends";
    import { createLayerPictures } from "./LayerPictures";
    import { showFriendLinkCard } from "./OpenFriendLink";
    import UniverseSearch from "./UniverseSearch.svelte";
    import { IconCheck, IconLink, IconSearch, IconUserCheck, IconUserPlus } from "@wa-icons";

    /**
     * Finding someone you know: your friend link, the people you've met (shared a bubble with, newest first), and a
     * search by name across all of Universe, which also opens a pasted friend link.
     */
    let met: FriendMetAnswer | undefined;
    let failed = false;
    const picture = createLayerPictures();

    onMount(() => {
        friendsStore
            .met()
            .then((answer) => (met = answer))
            .catch((e) => {
                console.warn("Friends: could not load the people you've met", e);
                failed = true;
            });
    });

    // ── Your friend link ──
    $: linkText = met?.linkCode ? `${window.location.host}/u/${met.linkCode}` : "";
    let copied = false;
    let copiedTimer: ReturnType<typeof setTimeout> | undefined;

    async function share() {
        const url = `${window.location.protocol}//${linkText}`;
        if (typeof navigator.share === "function") {
            try {
                await navigator.share({ url });
                return;
            } catch (e) {
                // Closing the share sheet is not a failure: only copy when sharing really could not happen.
                if (e instanceof DOMException && e.name === "AbortError") return;
            }
        }
        try {
            await navigator.clipboard.writeText(url);
            copied = true;
            if (copiedTimer) clearTimeout(copiedTimer);
            copiedTimer = setTimeout(() => (copied = false), 2000);
        } catch (e) {
            console.warn("Friends: could not copy the friend link", e);
        }
    }

    // ── People you've met ──
    // Blocks made on the map live in this browser, so the server cannot leave those people out.
    $: people = (met?.people ?? []).filter((person) => !blackListManager.isBlackListed(person.uuid));
    let pending = new Set<string>();

    async function add(person: FriendMetPerson, action: "request" | "accept") {
        pending = new Set(pending).add(person.uuid);
        await runFriendAction(person.uuid, person.name, action);
        pending.delete(person.uuid);
        pending = new Set(pending);
    }

    // ── By name or friend link ──
    let query = "";
    $: code = friendCodeIn(query);
    let openedCode: string | undefined;
    let missing = false;
    $: openLink(code);

    function openLink(wanted: string | undefined) {
        missing = false;
        if (!wanted) {
            openedCode = undefined;
            return;
        }
        if (wanted === openedCode) return;
        openedCode = wanted;
        friendsStore
            .link(wanted)
            .then((card) => {
                if (wanted !== openedCode) return;
                if (card.found && card.relationship !== "self") showFriendLinkCard(card, wanted);
                else if (!card.found) missing = true;
            })
            .catch((e) => console.warn("Friends: could not open the friend link", e));
    }

    onDestroy(() => {
        if (copiedTimer) clearTimeout(copiedTimer);
        chatInputFocusStore.set(false);
    });
</script>

<div class="flex flex-col gap-2 pb-3" data-testid="addFriendSections">
    {#if linkText}
        <div class="u-glass mx-3 flex flex-col gap-2 rounded-2xl p-3">
            <span class="u-eyebrow">{$LL.chat.friends.yourLink()}</span>
            <p class="m-0 text-sm text-white/80">{$LL.chat.friends.yourLinkHint()}</p>
            <div class="flex items-center gap-2">
                <div
                    class="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-full border border-solid border-white/10 bg-black/20 px-3.5 text-[13px] text-white/80"
                >
                    <IconLink font-size="18" class="shrink-0" aria-hidden="true" />
                    <span class="min-w-0 flex-1 truncate" dir="ltr" data-testid="friendLink">{linkText}</span>
                </div>
                <button
                    type="button"
                    class="u-cta m-0 flex h-11 shrink-0 items-center justify-center rounded-full px-5 text-sm font-bold text-white"
                    data-testid="friendLinkShare"
                    on:click={share}
                >
                    {copied ? $LL.chat.session.copied() : $LL.chat.friends.share()}
                </button>
            </div>
        </div>
    {:else if failed}
        <p class="m-0 px-4 text-sm text-white/60" role="status">{$LL.chat.friends.errors.generic()}</p>
    {/if}

    {#if people.length > 0}
        <h3 class="m-0 flex h-9 items-center gap-2.5 px-4 text-sm font-bold">
            <span class="u-eyebrow truncate">{$LL.chat.friends.peopleMet()}</span>
            <span class="u-count shrink-0">{people.length}</span>
        </h3>
        <ul class="m-0 flex list-none flex-col p-0" data-testid="peopleMet">
            {#each people as person (person.uuid)}
                {@const relationship = $relationshipsStore.get(person.uuid) ?? person.relationship}
                <li class="flex items-center gap-2 px-4 py-1.5" data-testid={`met-${person.name}`}>
                    <FriendAvatar picture={picture(person)} />
                    <div class="ms-1 flex min-w-0 flex-auto flex-col">
                        <span class="truncate text-sm font-bold">{person.name}</span>
                        <span class="truncate text-xs text-white/60"
                            >{[person.room, metWhen(person.metAt, Date.now(), $locale)]
                                .filter(Boolean)
                                .join(" · ")}</span
                        >
                    </div>
                    {#if relationship === "friends"}
                        <span class="flex shrink-0 items-center gap-1 ps-2 text-xs font-bold text-white/70">
                            <IconUserCheck font-size="14" />
                            {$LL.chat.friends.friendBadge()}
                        </span>
                    {:else if relationship === "request_sent"}
                        <span
                            class="flex h-8 shrink-0 items-center rounded-full bg-white/5 px-3 text-xs font-bold text-white/50"
                        >
                            {$LL.chat.friends.requested()}
                        </span>
                    {:else}
                        <button
                            type="button"
                            class="u-cta-secondary m-0 flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-bold text-white disabled:opacity-60 [@media(pointer:coarse)]:h-11"
                            aria-label={relationship === "request_received"
                                ? $LL.chat.friends.acceptFrom({ userName: person.name })
                                : $LL.chat.friends.addUserAsFriend({ userName: person.name })}
                            disabled={pending.has(person.uuid)}
                            data-testid={`add-met-${person.name}`}
                            on:click={() => add(person, relationship === "request_received" ? "accept" : "request")}
                        >
                            {#if relationship === "request_received"}
                                <IconCheck font-size="14" />
                                {$LL.chat.friends.accept()}
                            {:else}
                                <IconUserPlus font-size="14" />
                                {$LL.chat.friends.addFriend()}
                            {/if}
                        </button>
                    {/if}
                </li>
            {/each}
        </ul>
    {/if}

    <h3 class="m-0 flex h-9 items-center gap-2.5 px-4 text-sm font-bold">
        <span class="u-eyebrow truncate">{$LL.chat.friends.byName()}</span>
    </h3>
    <label class="u-glass mx-3 flex h-11 items-center gap-2.5 rounded-full px-3.5">
        <IconSearch font-size="18" class="shrink-0 text-white/60" aria-hidden="true" />
        <input
            type="search"
            autocomplete="off"
            class="m-0 h-full min-w-0 flex-1 border-none bg-transparent p-0 text-sm text-white placeholder:text-white/50 focus:outline-none"
            placeholder={$LL.chat.friends.nameOrLink()}
            aria-label={$LL.chat.friends.nameOrLink()}
            data-testid="addFriendSearch"
            bind:value={query}
            on:keydown|stopPropagation
            on:focusin={() => chatInputFocusStore.set(true)}
            on:focusout={() => chatInputFocusStore.set(false)}
        />
    </label>
    {#if code}
        {#if missing}
            <p class="m-0 px-4 text-sm text-white/60">{$LL.chat.friends.noUniverseMatch({ query })}</p>
        {/if}
    {:else if query.trim().length >= 2}
        <UniverseSearch query={query.trim()} />
    {:else}
        <p class="m-0 px-4 text-xs text-white/50">{$LL.chat.friends.searchHint()}</p>
    {/if}
</div>
