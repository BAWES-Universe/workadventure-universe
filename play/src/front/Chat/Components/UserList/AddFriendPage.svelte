<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { addFriendOpenStore } from "../../Stores/ChatStore";
    import AddFriendSections from "./AddFriendSections.svelte";
    import { friendNoticeStore } from "./FriendActions";
    import { IconChevronLeft, IconChevronRight } from "@wa-icons";

    /** "Add a friend", over the People tab; opened by the button beside the tabs. */
    const direction = document.documentElement.dir === "rtl" ? "rtl" : "ltr";
</script>

<div class="flex h-full flex-col" data-testid="addFriendPage">
    <div class="flex items-center gap-1 p-2">
        <button
            type="button"
            class="m-0 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl p-0 text-white hover:bg-white/10"
            aria-label={$LL.chat.friends.back()}
            title={$LL.chat.friends.back()}
            data-testid="addFriendBack"
            on:click={() => addFriendOpenStore.set(false)}
        >
            {#if direction === "rtl"}
                <IconChevronRight font-size="20" />
            {:else}
                <IconChevronLeft font-size="20" />
            {/if}
        </button>
        <h2 class="u-text-gradient m-0 grow truncate text-md font-bold">{$LL.chat.friends.addFriendTitle()}</h2>
    </div>
    <div class="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        {#if $friendNoticeStore}
            <p class="u-glass mx-3 mb-2 rounded-2xl px-3 py-2 text-sm text-white/85" role="status">
                {$friendNoticeStore}
            </p>
        {/if}
        <AddFriendSections />
    </div>
</div>
