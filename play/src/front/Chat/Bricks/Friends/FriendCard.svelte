<script lang="ts">
    import { onMount } from "svelte";
    import { locale } from "../../../../i18n/i18n-svelte";
    import { openDirectChatRoom } from "../../Utils";
    import { bricksPageOpenStore } from "../../Stores/ChatStore";
    import { botIdFromChatId } from "../../Bots/BotChatStatus";
    import BrickPicture from "../BrickPicture.svelte";
    import Pair from "./Pair.svelte";
    import { resolve, canRemember, sendShown, type Pointer, type Command, type Dialog } from "./FriendAsk";
    import { friendInbox, friendNews, act } from "./FriendInbox";
    import { direction, words } from "./words";
    import { openFriendSheet } from "./OpenFriendSheet";
    import "./friends.css";

    export let note: Pointer;
    export let sender: string | undefined = undefined;
    export let fallback = "";
    export let done: () => void = () => undefined;
    export let open: (view: Dialog) => void = openFriendSheet;
    let busy = false;
    let failed = false;
    let choice = "";
    let edit: { digest: string; value: string } | undefined;
    // A new notice means the question moved on: don't wait for the next minute
    onMount(() => friendNews());
    $: w = words($locale);
    $: data = $friendInbox.data;
    $: source = botIdFromChatId(sender);
    $: card = data && (!sender || source) ? resolve(data, note, source) : undefined;
    $: friend = card?.friend;
    $: c = card?.connection;
    $: ask = card?.ask;
    $: offer = card?.offer;
    $: preview = ask?.preview;
    $: if (edit && edit.digest !== preview?.digest) edit = undefined;
    $: who = friend?.name ?? w.friend;
    $: theirs = c ? c.friendBrick : friend?.brick ?? null;
    $: helper = theirs?.name ?? w.brick;
    $: selected =
        choice ||
        (c?.status === "incoming" && !data?.bricks.some((b) => b.id === c?.brickId) ? undefined : c?.brickId) ||
        data?.bricks.find((b) => b.isDefault)?.id ||
        data?.bricks[0]?.id ||
        "";
    $: mine = data?.bricks.find((b) => b.id === selected);
    $: disabled = busy || !!$friendInbox.offline;
    $: firstQuestion =
        c &&
        ask &&
        data?.asks
            .slice()
            .reverse()
            .find((a) => a.connectionId === c?.id)?.id === ask.id;

    async function submit(command: Command | undefined, personal = false) {
        if (!command || !data || disabled) return;
        const chatId = friend?.chatId;
        busy = true;
        failed = false;
        const ok = await act(data, command);
        busy = false;
        if (!ok) {
            failed = true;
            return;
        }
        edit = undefined;
        if (command.action !== "edit") done();
        if (personal && chatId) await message(chatId);
    }

    function confirmOffer() {
        if (!offer || !mine) return;
        const common = { requestKey: offer.id, question: offer.question };
        return submit(
            c
                ? { ...common, action: "ask", connectionId: c.id }
                : { ...common, action: "request", friendUuid: offer.friendUuid, brickId: mine.id }
        );
    }

    async function message(chatId: string) {
        bricksPageOpenStore.set(false);
        await openDirectChatRoom(chatId);
    }
</script>

<div class="fb fb-message" dir={direction($locale)} data-testid="friendCard" data-card={note.kind}>
    {#if $friendInbox.offline}
        <p role="status">{w.unavailable}</p>
    {:else if note.kind === "request" && friend && c?.status === "no-answer"}
        <p class="fb-bubble">{w.noAnswer(who)}</p>
        {#if friend.chatId}
            <button type="button" on:click={() => friend?.chatId && message(friend.chatId)}>{w.message(who)}</button>
        {/if}
    {:else if data && friend && (offer || note.kind === "request")}
        {#if offer && !c}
            <p class="fb-bubble">{w.invitation(who, helper)}</p>
        {/if}
        <div class="fb-card">
            {#if offer}
                <h3>{c ? w.asks(who) : w.connection(who)}</h3>
            {:else}
                <small>{w.from(who)}</small>
                <h3>{w.together(who)}</h3>
            {/if}
            <Pair
                self={data.self}
                other={friend}
                {mine}
                {theirs}
                options={c?.status === "connected" ? [] : data.bricks}
                choice={selected}
                on:pick={(event) => (choice = event.detail)}
            />
            <span class="fb-sub">{c?.status === "connected" ? w.question : w.first}</span>
            <p class="fb-exact" dir="auto">{offer?.question ?? c?.question}</p>
            {#if offer}
                {#if !c}<p class="fb-sub">{w.asksFirst(who)}</p>{/if}
                <div class="fb-actions">
                    <button type="button" class="fb-primary" disabled={disabled || !mine} on:click={confirmOffer}
                        >{w.asks(who)}</button
                    >
                    <button type="button" {disabled} on:click={() => submit({ action: "dismiss", id: note.id })}
                        >{w.notNow}</button
                    >
                </div>
            {:else if c}
                <p class="fb-sub">{w.details(mine?.name ?? w.brick, helper)}</p>
                <div class="fb-actions">
                    <button
                        type="button"
                        class="fb-primary"
                        disabled={disabled || !mine}
                        on:click={() => submit({ action: "accept", id: note.id, brickId: selected })}
                        >{w.connect}</button
                    >
                    <button type="button" {disabled} on:click={() => submit({ action: "refuse", id: note.id })}
                        >{w.notNow}</button
                    >
                </div>
                <button
                    type="button"
                    class="fb-link"
                    {disabled}
                    on:click={() => submit({ action: "block", id: note.id })}>{w.block(who)}</button
                >
            {/if}
        </div>
    {:else if ask && c && friend}
        {#if note.kind === "draft" && preview}
            <!-- A changed revision must also replace the actual button under a pointer or focused key. -->
            {#key preview.digest}
                <div class="fb-card">
                    <small>{w.asked(who)}</small>
                    {#if preview.topic === "private"}
                        <h3>{preview.privateCategory === "address" ? w.address(helper) : w.private}</h3>
                        {#if preview.privateCategory !== "address"}<p class="fb-sub" dir="auto">{ask.question}</p>{/if}
                        <p class="fb-sub">{preview.privateCategory === "address" ? w.addressNote : w.privateNote}</p>
                        <button
                            type="button"
                            class="fb-primary"
                            {disabled}
                            on:click={() => submit({ action: "decline", id: note.id })}>{w.dont}</button
                        >
                        {#if friend.chatId}<button
                                type="button"
                                {disabled}
                                on:click={() => submit({ action: "decline", id: note.id }, true)}
                                >{w.myself(who)}</button
                            >{/if}
                    {:else}
                        <h3>{w.sendTo(who)}</h3>
                        <p class="fb-sub" dir="auto">{ask.question}</p>
                        {#if edit}
                            <textarea aria-label={w.answer} dir="auto" bind:value={edit.value} {disabled} />
                            <div class="fb-actions">
                                <button
                                    type="button"
                                    class="fb-primary"
                                    disabled={disabled || !edit.value.trim()}
                                    on:click={() =>
                                        edit &&
                                        submit({ action: "edit", id: note.id, digest: edit.digest, words: edit.value })}
                                    >{w.preview}</button
                                >
                                <button type="button" {disabled} on:click={() => (edit = undefined)}>{w.cancel}</button>
                            </div>
                        {:else}
                            {#if preview.words}
                                <p class="fb-exact" dir="auto" data-testid="friendPreview">{preview.words}</p>
                                <button
                                    type="button"
                                    class="fb-primary"
                                    {disabled}
                                    on:click={() => ask && c && submit(sendShown(ask, c, false))}>{w.send}</button
                                >
                                {#if canRemember(ask, c)}
                                    <button
                                        type="button"
                                        {disabled}
                                        on:click={() => ask && c && submit(sendShown(ask, c, true))}
                                        >{w.free(who)}<span class="fb-sub">{w.topics}</span></button
                                    >
                                {/if}
                            {/if}
                            <div class="fb-actions">
                                <button
                                    type="button"
                                    {disabled}
                                    on:click={() =>
                                        preview && (edit = { digest: preview.digest, value: preview.words ?? "" })}
                                    >{preview.words ? w.change : w.answer}</button
                                >
                                <button
                                    type="button"
                                    {disabled}
                                    on:click={() => submit({ action: "decline", id: note.id })}>{w.notNow}</button
                                >
                            </div>
                        {/if}
                    {/if}
                </div>
            {/key}
        {:else if note.kind === "waiting" && ask.status === "waiting"}
            {#if firstQuestion && c.question === ask.question}<p class="fb-sub">{w.accepted(who)}</p>{/if}
            <p class="fb-bubble">{w.working(helper)}</p>
            <div class="fb-card fb-wait" aria-live="polite">
                <div class="fb-between"><b dir="auto">{ask.question}</b><small>● {w.live}</small></div>
                <div class="fb-row">
                    <BrickPicture look={theirs?.characterTextureId} size={34} />
                    <span><b>{helper}, {w.whose(who)}</b><span class="fb-sub">{w.waitingFor(who)}</span></span>
                    <strong>{w.waiting}</strong>
                </div>
                <button type="button" {disabled} on:click={() => submit({ action: "stop", id: note.id })}
                    >{w.stop}</button
                >
            </div>
        {:else if note.kind === "waiting"}
            <button type="button" class="fb-link" on:click={() => open({ screen: "record", id: note.id })}
                >{w.said}</button
            >
        {:else if ask.status === "answered"}
            <p class="fb-bubble" dir="auto">{ask.answer}</p>
            <button type="button" class="fb-link fb-worked" on:click={() => open({ screen: "record", id: note.id })}
                >{w.worked(helper)}</button
            >
        {:else if ask.status === "no-answer"}
            <div class="fb-card fb-wait">
                <b dir="auto">{ask.question}</b>
                <div class="fb-row">
                    <BrickPicture look={theirs?.characterTextureId} size={34} />
                    <span><b>{helper}, {w.whose(who)}</b><span class="fb-sub">{w.nothing(who)}</span></span>
                    <span class="fb-sub">{w.no}</span>
                </div>
            </div>
            <p class="fb-bubble">{w.noAnswer(who)}</p>
            {#if friend.chatId}<button type="button" on:click={() => friend?.chatId && message(friend.chatId)}
                    >{w.message(who)}</button
                >{/if}
        {/if}
    {:else}
        <p class="fb-sub">{data ? w.closed : fallback || w.busy}</p>
    {/if}
    {#if failed}<p role="alert">{w.failed}</p>{/if}
</div>
