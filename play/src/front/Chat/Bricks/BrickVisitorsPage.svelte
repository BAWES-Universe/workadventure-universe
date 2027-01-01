<script lang="ts">
    import { onMount } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import PanelHeader from "../../Components/MapEditor/EditMode/PanelHeader.svelte";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import { openBrickChat } from "./BrickChat";
    import {
        ago,
        brickWebsite,
        chatRows,
        refusalCode,
        visitorChat,
        type VisitorChat,
        type VisitorChatRow,
    } from "./Website";
    import "./BrickGroups.css";
    import "./BrickWebsite.css";

    /**
     * A Brick's "Visitors' chats" (item 73): the chats from the owner's sites, newest first, and one chat at a time. The
     * owner reads here and answers as themself (by email, when the visitor left one); nothing here writes to the visitor.
     */
    export let botId: string;
    export let name: string;
    export let onBack: () => void;

    // Orbit supplies a stable label such as "Visitor 4F2A". Keep its identifier in both languages.
    const visitorLabel = (label: string, visitor: string) => label.replace(/^Visitor (?=[0-9A-F]{4}$)/, visitor + " ");

    let rows: VisitorChatRow[] = [];
    let next: string | null = null;
    let state: "loading" | "ready" | "failed" = "loading";
    let openId: string | undefined;
    // Each look at a chat: an answer to an earlier one, also of the same chat, is dropped
    let look = 0;
    let chat: VisitorChat | undefined;
    let chatProblem = "";
    let busy = false;
    let readingMore = false;
    // Older chats that did not load: the rows and where they stopped are kept for another try
    let moreFailed = false;
    let now = Date.now();
    // Counts the accounts and Orbits this page has shown: an answer that started under an earlier one is dropped
    let identity = 0;

    /** What is on screen was the previous account's: it goes, with whatever was on its way. */
    function forget() {
        identity += 1;
        look += 1;
        rows = [];
        next = null;
        openId = undefined;
        chat = undefined;
        chatProblem = "";
        busy = false;
        readingMore = false;
        moreFailed = false;
    }

    async function load() {
        const whose = identity;
        state = "loading";
        try {
            const read = chatRows(await botApiService.getBrickWebsiteChats(botId));
            if (whose !== identity) return;
            rows = read.chats;
            next = read.next;
            now = Date.now();
            state = "ready";
        } catch (error) {
            if (whose !== identity) return;
            console.warn("Could not read the visitors' chats", error);
            state = "failed";
        }
    }

    function more() {
        if (!next || readingMore) return;
        readingMore = true;
        moreFailed = false;
        const whose = identity;
        botApiService
            .getBrickWebsiteChats(botId, next)
            .then((answer) => {
                if (whose !== identity) return;
                const read = chatRows(answer);
                rows = [...rows, ...read.chats.filter((row) => !rows.some((known) => known.id === row.id))];
                next = read.next;
            })
            .catch((error: unknown) => {
                if (whose !== identity) return;
                console.warn("Could not read older visitors' chats", error);
                moreFailed = true;
            })
            .finally(() => {
                if (whose === identity) readingMore = false;
            });
    }

    /** How many "carry on" have gone through: a chat read that crossed one is out of date. */
    let carried = 0;

    async function open(id: string) {
        const mine = ++look;
        const carriedBefore = carried;
        openId = id;
        chat = undefined;
        chatProblem = "";
        try {
            const read = visitorChat(await botApiService.getBrickWebsiteChat(botId, id));
            if (mine !== look) return;
            if (carried !== carriedBefore) return open(id);
            chat = read;
            now = Date.now();
        } catch (error) {
            if (mine !== look) return;
            console.warn("Could not read a visitor's chat", error);
            chatProblem =
                refusalCode(error) === "chat_gone"
                    ? $LL.chat.brick.website.chatGone()
                    : $LL.chat.brick.website.chatsLoadFailed();
        }
    }

    function back() {
        look += 1;
        openId = undefined;
        chat = undefined;
    }

    function carryOn(id: string) {
        if (busy) return;
        busy = true;
        chatProblem = "";
        const view = look;
        const whose = identity;
        botApiService
            .carryOnBrickWebsiteChat(botId, id)
            .then(() => {
                if (whose !== identity) return;
                carried += 1;
                if (chat?.id === id) chat = { ...chat, asking: false };
                rows = rows.map((row) => (row.id === id ? { ...row, asking: false } : row));
                // The row on the Brick page counts who still asks
                return brickWebsite(botId).load();
            })
            .catch((error: unknown) => {
                console.warn("Could not let the Brick carry on", error);
                // Said only where it was asked: another chat may be open by now
                if (view === look) chatProblem = $LL.chat.brick.website.saveFailed();
            })
            .finally(() => {
                if (whose === identity) busy = false;
            });
    }

    function openOwnChat() {
        openBrickChat(botId).catch((error) => console.error(error));
    }

    onMount(() => {
        load().catch((error) => console.error(error));
        // The account or Orbit can change in place: what is theirs now is read, and the listener goes with the page
        return botApiService.onIdentityChange(() => {
            forget();
            load().catch((error) => console.error(error));
        });
    });
</script>

{#if openId}
    <div class="dp bw flex h-full min-h-0 flex-col" data-testid="brickVisitorChat">
        <PanelHeader
            title={visitorLabel(chat?.label ?? rows.find((row) => row.id === openId)?.label ?? "", $LL.chat.role.visitor())}
            onBack={back}
            backLabel={$LL.chat.brick.website.chatsTitle()}
            canHide={false}
        />
        <div class="bw-body">
            {#if chatProblem}
                <p class="bw-bad" role="alert" data-testid="visitorChatProblem">{chatProblem}</p>
            {/if}
            {#if chat}
                <p class="bw-lead">{$LL.chat.brick.website.noAccount({ site: chat.site })}</p>
                {#if chat.email}
                    <div class="bw-mail">
                        <span dir="ltr" data-testid="visitorEmail">{chat.email}</span>
                        <a href="mailto:{encodeURIComponent(chat.email).replace('%40', '@')}" data-testid="visitorReply"
                            >{$LL.chat.brick.website.replyByEmail()}</a
                        >
                    </div>
                {/if}
                {#each chat.messages as message, index (index)}
                    <div
                        class="bw-msg"
                        class:visitor={message.from === "visitor"}
                        dir="auto"
                        data-testid="visitorMessage"
                    >
                        {message.text}
                        {#each message.files as file, at (at)}
                            <small dir="auto">{file}</small>
                        {/each}
                    </div>
                {/each}
                {#if chat.sentAt}
                    <p class="bw-sys">{$LL.chat.brick.website.sentToYou({ when: ago(chat.sentAt, now, $locale) })}</p>
                    <section class="bw-reply" data-testid="visitorReplyAsYou">
                        <b>{$LL.chat.brick.website.replyAsYou()}</b>
                        <p>
                            {chat.email
                                ? $LL.chat.brick.website.replyWithEmail({ name })
                                : $LL.chat.brick.website.replyNoEmail()}
                        </p>
                        <div class="bw-acts">
                            <button
                                type="button"
                                class="bw-small go"
                                data-testid="visitorOpenChat"
                                on:click={openOwnChat}>{$LL.chat.brick.website.openChat()}</button
                            >
                            {#if chat.asking}
                                <button
                                    type="button"
                                    class="bw-small"
                                    data-testid="visitorCarryOn"
                                    disabled={busy}
                                    on:click={() => chat && carryOn(chat.id)}
                                    >{$LL.chat.brick.website.carryOn({ name })}</button
                                >
                            {/if}
                        </div>
                    </section>
                {/if}
            {:else if !chatProblem}
                <p class="bkg-lead">{$LL.chat.brick.loading()}</p>
            {/if}
        </div>
    </div>
{:else}
    <div class="dp bw flex h-full min-h-0 flex-col" data-testid="brickVisitorsPage">
        <PanelHeader title={$LL.chat.brick.website.chatsTitle()} {onBack} backLabel={name} canHide={false} />
        <div class="bw-body">
            <p class="bw-lead">{$LL.chat.brick.website.chatsLead({ name })}</p>
            {#if state === "failed"}
                <div class="bkg-retry">
                    <p class="bkg-lead" data-testid="visitorsFailed">{$LL.chat.brick.website.chatsLoadFailed()}</p>
                    <PageButton testId="visitorsRetry" on:click={load}>{$LL.chat.brick.website.retry()}</PageButton>
                </div>
            {:else if state === "loading"}
                <p class="bkg-lead">{$LL.chat.brick.loading()}</p>
            {:else}
                {#each rows as row (row.id)}
                    <button type="button" class="bw-chat" data-testid="visitorRow" on:click={() => open(row.id)}>
                        <span class="bw-chat-words">
                            <b>{visitorLabel(row.label, $LL.chat.role.visitor())}</b>
                            <small
                                ><bdi>{row.preview}</bdi> · <bdi dir="ltr">{row.site}</bdi> · {ago(
                                    row.lastAt,
                                    now,
                                    $locale
                                )}</small
                            >
                        </span>
                        {#if row.asking}
                            <span class="bw-pill asked">{$LL.chat.brick.website.asked()}</span>
                        {:else if row.answered}
                            <span class="bw-pill">{$LL.chat.brick.website.answered({ name })}</span>
                        {/if}
                    </button>
                {:else}
                    <p class="bkg-lead" data-testid="visitorsNone">{$LL.chat.brick.website.chatsEmpty()}</p>
                {/each}
                {#if next}
                    {#if moreFailed}
                        <p class="bw-bad" role="alert" data-testid="visitorsMoreFailed">
                            {$LL.chat.brick.website.chatsLoadFailed()}
                        </p>
                    {/if}
                    <button
                        type="button"
                        class="bw-small"
                        data-testid="visitorsMore"
                        disabled={readingMore}
                        on:click={more}
                        >{moreFailed ? $LL.chat.brick.website.retry() : $LL.chat.brick.website.more()}</button
                    >
                {/if}
            {/if}
        </div>
    </div>
{/if}
