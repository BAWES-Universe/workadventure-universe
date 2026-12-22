<script lang="ts">
    import { readable } from "svelte/store";
    import LL from "../../../i18n/i18n-svelte";
    import ProfileCard from "../../Components/VisitCard/ProfileCard.svelte";
    import { profileCardStore, type ProfileCardState } from "../../Components/VisitCard/ProfileCard";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import { runFriendAction } from "../Components/UserList/FriendActions";
    import { waitingMeetRequests } from "./MeetStores";
    import { openChatWithFriend } from "./MeetActions";

    /**
     * In the person's own Brick chat: someone asked to meet them, with their own words (approved mock step 17). Nothing
     * opens until "Say yes". "Not now" tells the sender nothing. One request at a time, the oldest first.
     */
    let busy = false;
    let profileFor: string | undefined;
    // Said after a block, when the request itself has left the list
    let blocked: string | undefined;

    $: request = $waitingMeetRequests[0];
    $: card =
        request && profileFor === request.uuid
            ? profileCardStore(request.uuid, (uuid) => botApiService.getProfileCard(uuid))
            : readable<ProfileCardState | undefined>(undefined);

    function act(action: "accept" | "ignore" | "block") {
        if (!request || busy) return;
        const { uuid, name } = request;
        busy = true;
        blocked = undefined;
        answer(uuid, name, action)
            .catch((error) => console.error("Could not answer a request to meet", error))
            .finally(() => {
                busy = false;
            });
    }

    async function answer(uuid: string, name: string, action: "accept" | "ignore" | "block") {
        if (!(await runFriendAction(uuid, name, action))) return;
        if (action === "block") blocked = name;
        if (action === "accept") await openChatWithFriend(uuid);
    }
</script>

{#if request}
    <section class="meet mx-4 mb-2 flex flex-col" data-testid="meetRequest">
        {#if request.sharedWorld}
            <span class="eyebrow" dir="auto">{$LL.chat.meet.alsoIn({ world: request.sharedWorld })}</span>
        {/if}
        <b class="title" dir="auto">{$LL.chat.meet.wantsToMeet({ name: request.name })}</b>
        <span class="small" dir="auto">{$LL.chat.meet.ownWords({ name: request.name })}</span>
        <blockquote class="words" dir="auto">{request.reason}</blockquote>
        {#if profileFor === request.uuid}
            {#if $card?.kind === "card" && $card.card}
                <ProfileCard card={$card.card} />
            {:else if $card?.kind === "card"}
                <span class="small" dir="auto">{$LL.chat.meet.nothingOnProfile({ name: request.name })}</span>
            {/if}
        {/if}
        <p class="small" dir="auto">{$LL.chat.meet.sayYesMeans({ name: request.name })}</p>
        <button
            type="button"
            class="option main"
            disabled={busy}
            data-testid="meetSayYes"
            on:click={() => act("accept")}>{$LL.chat.meet.sayYes()}</button
        >
        <button type="button" class="option" disabled={busy} data-testid="meetNotNow" on:click={() => act("ignore")}
            >{$LL.chat.meet.notNow()}</button
        >
        <button
            type="button"
            class="quiet"
            aria-expanded={profileFor === request.uuid}
            data-testid="meetProfile"
            on:click={() => (profileFor = profileFor === request?.uuid ? undefined : request?.uuid)}
            >{profileFor === request.uuid
                ? $LL.chat.meet.hideProfile()
                : $LL.chat.meet.seeProfile({ name: request.name })}</button
        >
        <button type="button" class="quiet" disabled={busy} data-testid="meetBlock" on:click={() => act("block")}
            >{$LL.chat.meet.block({ name: request.name })}</button
        >
    </section>
{:else if blocked}
    <p class="small mx-4 mb-2 text-center" dir="auto" data-testid="meetBlocked">
        {$LL.chat.meet.blocked({ name: blocked })}
    </p>
{/if}

<style>
    /* The same card as a Brick's ask-first card */
    .meet {
        gap: 8px;
        max-height: 60vh;
        overflow-y: auto;
        padding: 12px;
        border-radius: 16px;
        color: #fff;
        background: linear-gradient(160deg, rgba(31, 28, 47, 0.96), rgba(20, 18, 30, 0.97));
        box-shadow: 0 0 0 1px rgba(167, 139, 250, 0.32), 0 0 24px -12px rgba(134, 41, 252, 0.55);
        overflow-wrap: anywhere;
    }
    .meet > :global(*) {
        flex-shrink: 0;
    }
    .eyebrow {
        font-size: 12px;
        font-weight: 600;
        color: #c4b5fd;
    }
    .title {
        font-size: 14px;
        line-height: 19px;
    }
    .small {
        margin-top: 0;
        font-size: 12px;
        line-height: 17px;
        color: rgba(255, 255, 255, 0.66);
    }
    .words {
        margin: 0;
        padding: 8px 10px;
        border: 0;
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.05);
        font-size: 13px;
        line-height: 18px;
    }
    .option,
    .quiet {
        min-height: 44px;
        margin: 0;
        padding: 6px 16px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
        font: inherit;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .option.main {
        border: 0;
        background: linear-gradient(90deg, #8629fc, #4156f6);
    }
    .quiet {
        border: 0;
        background: transparent;
        font-size: 13px;
        font-weight: 600;
        color: #c9b8ff;
    }
    button:disabled {
        opacity: 0.45;
        cursor: default;
    }
    button:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
</style>
