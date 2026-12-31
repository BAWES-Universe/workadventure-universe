<script lang="ts">
    import { tick } from "svelte";
    import { closeModal } from "svelte-modals";
    import { locale } from "../../../../i18n/i18n-svelte";
    import { openDirectChatRoom } from "../../Utils";
    import { bricksPageOpenStore } from "../../Stores/ChatStore";
    import BrickPicture from "../BrickPicture.svelte";
    import { lastSeenDay } from "../../Components/UserList/Friends";
    import { friendInbox, act } from "./FriendInbox";
    import { direction, words } from "./words";
    import { QUESTION_MAX, tidyQuestion } from "./FriendAsk";
    import type { Dialog, Command, Share } from "./FriendAsk";
    import FriendCard from "./FriendCard.svelte";
    import Pair from "./Pair.svelte";
    import "./friends.css";

    export let isOpen: boolean;
    export let view: Dialog;
    export let close: () => void = closeModal;

    let history: Dialog[] = [];
    let busy = false;
    let failed = false;
    let question = "";
    let reviewing = false;
    let requestKey = "";
    let choice = "";
    let heading: HTMLButtonElement;
    let account: string | undefined;

    $: data = $friendInbox.data;
    $: if (data && !account) account = data.self.uuid;
    $: if (account && data?.self.uuid !== account) close();
    $: w = words($locale);
    $: askId = view.screen === "record" ? view.id : undefined;
    $: ask = askId ? data?.asks.find((a) => a.id === askId) : undefined;
    $: connectionId = view.screen === "connection" || view.screen === "end" ? view.id : ask?.connectionId;
    $: friendUuid = view.screen === "new" ? view.friendUuid : undefined;
    $: c = data?.connections.find((item) =>
        connectionId ? item.id === connectionId : item.friendUuid === friendUuid && item.status === "connected"
    );
    $: friend = data?.friends.find((f) => f.uuid === (c?.friendUuid ?? friendUuid));
    $: who = friend?.name ?? c?.friendName ?? w.friend;
    $: selected = choice || c?.brickId || data?.bricks.find((b) => b.isDefault)?.id || data?.bricks[0]?.id || "";
    $: mine = data?.bricks.find((b) => b.id === selected);
    $: myName = mine?.name ?? c?.brickName ?? w.brick;
    $: theirs = c ? c.friendBrick : friend?.brick ?? null;
    $: other = theirs?.name ?? w.brick;
    $: choices =
        data?.friends.filter(
            (person) =>
                person.brick &&
                !data.connections.some(
                    (row) =>
                        row.friendUuid === person.uuid && ["incoming", "outgoing", "connected"].includes(row.status)
                )
        ) ?? [];
    $: records = data?.asks.filter((a) => a.connectionId === c?.id) ?? [];
    $: disabled = busy || !!$friendInbox.offline;
    $: tidied = tidyQuestion(question);
    $: title =
        view.screen === "new"
            ? c
                ? w.newAsk
                : w.connectFriend
            : view.screen === "record"
            ? w.said
            : view.screen === "card"
            ? w.friends
            : w.andYou(who);

    function go(next: Dialog, remember = true) {
        if (remember) history = [...history, view];
        failed = false;
        reviewing = false;
        question = "";
        choice = "";
        view = next;
        tick()
            .then(() => heading?.focus())
            .catch((error) => console.error(error));
    }
    function back() {
        if (reviewing) {
            reviewing = false;
            return;
        }
        const previous = history.pop();
        if (previous) go(previous, false);
        else close();
    }

    function show(node: HTMLDialogElement) {
        node.showModal();
        return { destroy: () => node.close() };
    }
    function date(at: string, locale: string) {
        return new Date(at).toLocaleDateString(locale, { day: "numeric", month: "long" });
    }
    function time(at: string | undefined, locale: string) {
        return at ? new Date(at).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" }) : "";
    }

    async function submit(command: Command) {
        if (!data || disabled) return;
        busy = true;
        failed = !(await act(data, command));
        busy = false;
        if (!failed && command.action !== "share") close();
    }
    function share(value: Share) {
        if (c) return submit({ action: "share", id: c.id, share: value });
        return;
    }

    function send() {
        if (!friend || !mine || !reviewing || !requestKey) return;
        return submit(
            c
                ? { action: "ask", connectionId: c.id, question, requestKey }
                : { action: "request", friendUuid: friend.uuid, brickId: mine.id, question, requestKey }
        );
    }
    async function message(chatId: string) {
        close();
        bricksPageOpenStore.set(false);
        await openDirectChatRoom(chatId);
    }
</script>

{#if isOpen}
    <dialog
        class="fb fb-sheet"
        dir={direction($locale)}
        aria-label={title}
        use:show
        on:cancel|preventDefault={back}
        data-testid="friendSheet"
    >
        <header>
            <button type="button" aria-label={w.back} bind:this={heading} class="fb-back" on:click={back}
                ><span class="fb-chevron" aria-hidden="true">‹</span></button
            >
            <h2>{title}</h2>
        </header>
        {#if $friendInbox.offline}
            <p role="status">{w.unavailable}</p>
        {:else if !data}
            <p role="status">{w.busy}</p>
        {:else if view.screen === "card"}
            <FriendCard note={view.note} done={close} open={go} />
        {:else if view.screen === "new"}
            {#if !friend}
                {#each choices as candidate (candidate.uuid)}
                    <button
                        type="button"
                        class="fb-row"
                        on:click={() => go({ screen: "new", friendUuid: candidate.uuid })}
                    >
                        <BrickPicture look={candidate.brick?.characterTextureId} /><b>{candidate.name ?? w.friend}</b>
                        <span class="fb-sub">{candidate.brick?.name}</span>
                    </button>
                {:else}
                    <p>{w.none}</p>
                {/each}
            {:else}
                <section class="fb-card">
                    <h3>{c ? w.asks(who) : w.connection(who)}</h3>
                    <Pair
                        self={data.self}
                        other={friend}
                        {mine}
                        {theirs}
                        options={c ? [] : data.bricks}
                        choice={selected}
                        on:pick={(event) => (choice = event.detail)}
                    />
                    <span class="fb-sub">{c ? w.question : w.first}</span>
                    {#if reviewing}
                        <p class="fb-exact" dir="auto">{question}</p>
                        {#if !c}<p class="fb-sub">{w.asksFirst(who)}</p>{/if}
                        <div class="fb-actions">
                            <button type="button" class="fb-primary" disabled={disabled || !mine} on:click={send}
                                >{w.asks(who)}</button
                            >
                            <button type="button" {disabled} on:click={close}>{w.notNow}</button>
                        </div>
                    {:else}
                        <input
                            type="text"
                            dir="auto"
                            maxlength={QUESTION_MAX}
                            aria-label={c ? w.question : w.first}
                            bind:value={question}
                        />
                        <button
                            type="button"
                            class="fb-primary"
                            disabled={disabled || !mine || !tidied}
                            on:click={() => {
                                question = tidied;
                                requestKey = crypto.randomUUID();
                                reviewing = true;
                            }}>{w.review}</button
                        >
                    {/if}
                </section>
            {/if}
        {:else if c && friend}
            {#if view.screen === "record" && ask}
                {@const own = ask.role === "asker"}
                {@const from = own ? myName : other}
                {@const to = own ? other : myName}
                <p class="fb-sub">{ask.question}, {lastSeenDay(ask.createdAt, Date.now(), $locale)}</p>
                <small>{w.both(who)}</small>
                <div class="fb-row fb-line">
                    <BrickPicture look={own ? mine?.characterTextureId : theirs?.characterTextureId} />
                    <span
                        ><span class="fb-sub">{w.to(from, to)} · {time(ask.createdAt, $locale)}</span>
                        <span dir="auto" class="fb-words">{ask.question}</span>
                        <span class="fb-ok">✓ {own ? w.youAsked : w.theyAsked(who)}</span></span
                    >
                </div>
                {#if ask.status === "answered"}
                    <div class="fb-row fb-line">
                        <BrickPicture look={own ? theirs?.characterTextureId : mine?.characterTextureId} />
                        <span
                            ><span class="fb-sub">{w.to(to, from)} · {time(ask.sentAt, $locale)}</span>
                            <span dir="auto" class="fb-words">{ask.answer}</span>
                            <span class="fb-ok">✓ {ask.automatic ? w.automatic : own ? w.sent(who) : w.youSent}</span
                            ></span
                        >
                    </div>
                    {#if own}
                        <small>{w.only}</small>
                        <div class="fb-row fb-line">
                            <BrickPicture look={mine?.characterTextureId} /><span>
                                <span class="fb-sub">{w.to(myName, w.me)} · {time(ask.sentAt, $locale)}</span>
                                <span>{w.privateReply(other)}</span></span
                            >
                        </div>
                    {/if}
                {:else}
                    <p class="fb-sub">{ask.status === "waiting" ? w.waiting : w.no}</p>
                    {#if own && ask.status === "waiting"}
                        <button type="button" {disabled} on:click={() => ask && submit({ action: "stop", id: ask.id })}
                            >{w.stop}</button
                        >
                    {/if}
                {/if}
                {#if c.status === "connected"}
                    <button type="button" class="fb-bottom" on:click={() => c && go({ screen: "connection", id: c.id })}
                        >{w.may(who)}</button
                    >
                {/if}
            {:else if view.screen === "end"}
                <Pair self={data.self} other={friend} {mine} {theirs} ending />
                <section class="fb-card">
                    <h3>{w.endTitle(who)}</h3>
                    <p class="fb-sub">{w.endNote}</p>
                    <div class="fb-actions">
                        <button
                            type="button"
                            class="fb-danger"
                            {disabled}
                            on:click={() => c && submit({ action: "end", id: c.id })}>{w.endIt}</button
                        >
                        <button type="button" {disabled} on:click={back}>{w.keep}</button>
                    </div>
                </section>
            {:else}
                <Pair self={data.self} other={friend} {mine} {theirs} />
                {#if c.status === "connected"}
                    {#if c.acceptedAt}<p class="fb-sub fb-center">{w.connected(date(c.acceptedAt, $locale))}</p>{/if}
                    <small>{w.asksYou(other, myName)}</small>
                    <div class="fb-permissions" role="group" aria-label={w.asksYou(other, myName)}>
                        <button type="button" aria-pressed={c.share === "ask"} {disabled} on:click={() => share("ask")}
                            >{w.askMe}<span class="fb-sub">{w.firstSee}</span></button
                        >
                        {#if c.calendar}
                            <button
                                type="button"
                                aria-pressed={c.share === "free"}
                                {disabled}
                                on:click={() => share("free")}
                                >{w.free(who)}<span class="fb-sub">{w.topics}</span></button
                            >
                        {/if}
                        <button
                            type="button"
                            aria-pressed={c.share === "never"}
                            {disabled}
                            on:click={() => share("never")}>{w.never}</button
                        >
                    </div>
                    {#if c.calendar}<p class="fb-sub">{w.freeNote}</p>{/if}
                    <div class="fb-divider">
                        <b>{w.who}</b>
                        <p class="fb-sub">{c.ownKey ? w.own(myName) : w.universe}</p>
                    </div>
                {:else if c.status === "ended"}
                    <p class="fb-sub">{w.ended}</p>
                {:else if c.status === "outgoing"}
                    <p class="fb-exact" dir="auto">{c.question}</p>
                    <p>{w.waitingFor(who)}</p>
                    <button type="button" {disabled} on:click={() => c && submit({ action: "withdraw", id: c.id })}
                        >{w.stop}</button
                    >
                {:else if c.status === "no-answer"}
                    <p>{w.noAnswer(who)}</p>
                    {#if friend.chatId}<button type="button" on:click={() => friend?.chatId && message(friend.chatId)}
                            >{w.message(who)}</button
                        >{/if}
                {/if}
                {#each records as record (record.id)}
                    <button type="button" class="fb-row" on:click={() => go({ screen: "record", id: record.id })}>
                        <svg
                            width="22"
                            height="22"
                            viewBox="0 0 24 24"
                            aria-hidden="true"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.8"
                            stroke-linejoin="round"
                        >
                            <path d="M9 12V4h12v11l-3-3H9Zm6 3v3H6l-3 3V10h3" />
                        </svg>
                        <span
                            ><b>{w.said}</b><span class="fb-sub"
                                >{record.question}, {lastSeenDay(record.createdAt, Date.now(), $locale)}</span
                            ></span
                        >
                        <span class="fb-chevron" aria-hidden="true">›</span>
                    </button>
                {/each}
                {#if c.status === "connected"}
                    {#if !records.some((item) => item.status === "waiting")}
                        <button
                            type="button"
                            class="fb-link"
                            disabled={disabled || !mine}
                            on:click={() => friend && go({ screen: "new", friendUuid: friend.uuid })}>{w.newAsk}</button
                        >
                    {/if}
                    <button
                        type="button"
                        class="fb-bottom fb-link fb-red"
                        {disabled}
                        on:click={() => c && go({ screen: "end", id: c.id })}>{w.end}</button
                    >
                {/if}
            {/if}
        {:else}
            <p>{w.closed}</p>
        {/if}
        {#if failed}<p role="alert">{w.failed}</p>{/if}
    </dialog>
{/if}
