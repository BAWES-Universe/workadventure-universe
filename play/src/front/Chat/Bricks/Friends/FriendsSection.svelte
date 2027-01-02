<script lang="ts">
    import { onDestroy } from "svelte";
    import { derived } from "svelte/store";
    import { locale } from "../../../../i18n/i18n-svelte";
    import { lastSeenDay } from "../../Components/UserList/Friends";
    import { addNeedsYou, type NeedsYouRow } from "../NeedsYou";
    import BrickPicture from "../BrickPicture.svelte";
    import { friendInbox } from "./FriendInbox";
    import { needsDecision, resolve } from "./FriendAsk";
    import { openFriendSheet } from "./OpenFriendSheet";
    import { direction, words } from "./words";
    import "./friends.css";

    const decisions = derived([friendInbox, locale], ([view, language]): NeedsYouRow[] => {
        const data = view.data;
        if (!data || view.offline) return [];
        const text = words(language);
        return needsDecision(data).flatMap((note) => {
            const card = resolve(data, note);
            if (!card) return [];
            const who = card.friend.name ?? text.friend;
            const id = card.offer?.brickId ?? card.connection?.brickId;
            const brick = data.bricks.find((b) => b.id === id);
            const title =
                note.kind === "request"
                    ? text.together(who)
                    : note.kind === "offer"
                    ? card.connection
                        ? text.asks(who)
                        : text.connection(who)
                    : card.ask?.preview?.topic === "private"
                    ? text.private
                    : text.sendTo(who);
            return [
                {
                    key: `friend:${note.kind}:${note.id}`,
                    title,
                    sub: brick?.name,
                    picture: { look: brick?.characterTextureId ?? null },
                    button: text.see,
                    open: () => openFriendSheet({ screen: "card", note }),
                },
            ];
        });
    });
    onDestroy(addNeedsYou(decisions));
    $: data = $friendInbox.data;
    $: w = words($locale);
</script>

{#if data}
    <section class="fb fb-list" dir={direction($locale)} data-testid="friendBricks">
        <h3>{w.friends}</h3>
        {#if $friendInbox.offline}
            <p role="status">{w.unavailable}</p>
        {:else}
            {#each data.connections.filter((c) => c.status !== "incoming") as connection (connection.id)}
                {@const who = connection.friendName ?? w.friend}
                {@const when = lastSeenDay(connection.acceptedAt ?? connection.createdAt, Date.now(), $locale)}
                <button
                    type="button"
                    class="fb-row"
                    on:click={() => openFriendSheet({ screen: "connection", id: connection.id })}
                >
                    <BrickPicture look={connection.friendBrick?.characterTextureId} size={40} />
                    <span
                        ><b>{connection.friendBrick?.name ?? who}</b>
                        <span class="fb-sub"
                            >{connection.status === "connected"
                                ? w.linked(who, when)
                                : connection.status === "ended"
                                ? w.ended
                                : w.requested(who, when)}</span
                        >
                    </span>
                    {#if connection.status === "outgoing"}<span class="fb-status">{w.waiting}</span>
                    {:else if connection.status === "no-answer"}<span class="fb-status">{w.no}</span>
                    {:else}<span class="fb-chevron" aria-hidden="true">›</span>{/if}
                </button>
            {/each}
            <button type="button" class="fb-row" on:click={() => openFriendSheet({ screen: "new" })}>
                <span class="fb-plus" aria-hidden="true">+</span>
                <span><b>{w.connectFriend}</b><span class="fb-sub">{w.saysYes}</span></span>
            </button>
        {/if}
    </section>
{/if}
