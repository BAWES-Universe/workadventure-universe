<script lang="ts">
    import { readable } from "svelte/store";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import type { ChatMessage } from "../../Connection/ChatConnection";
    import { joinNames } from "./Team";
    import { postImage, type teamPosts, type TeamPost } from "./TeamPosts";
    import "./team.css";

    export let postId: string;
    export let posts: ReturnType<typeof teamPosts>;
    export let messages: readonly ChatMessage[];
    let editing: { revision: number; text: string } | undefined;
    $: t = $LL.chat.brick.team;
    $: post = $posts.data?.posts.find((item) => item.id === postId);
    $: runners = joinNames($posts.data?.runners ?? [], $locale);
    $: runs = $posts.data?.part === "runs";
    $: mayChange = !!post && (post.mine || runs) && (post.status === "pending" || post.status === "approved");
    $: mayStop = mayChange || (!!post && post.status === "paused" && (post.mine || runs));
    $: picture = postImage(messages, post?.imageEventId);
    $: media = picture?.content ?? readable(undefined);
    $: deleted = picture?.isDeleted ?? readable(true);
    $: preview = !$deleted && $media?.url?.startsWith("blob:") ? $media.url : undefined;
    $: app = $posts.data?.apps.find((entry) => entry.id === post?.appId);
    $: if (editing && (!mayChange || post?.revision !== editing.revision)) editing = undefined;
    $: labels = {
        pending: t.needsYes(),
        approved: t.goingOut(),
        stopped: t.stoppedPost(),
        sent: t.sentPost(),
        paused: t.pausedPost(),
        failed: t.failedPost(),
        sending: t.goingOut(),
    };

    function when(value: string, language: string, day = false) {
        return new Date(value).toLocaleTimeString(language, {
            ...(day ? { weekday: "short" as const } : {}),
            hour: "numeric",
            minute: "2-digit",
        });
    }
    function decide(item: TeamPost, action: "approve" | "stop" | "takeOver") {
        void posts.submit({ action, id: item.id, revision: item.revision });
    }
    function change(item: TeamPost) {
        if (!editing || item.revision !== editing.revision || !editing.text.trim()) return;
        void posts.submit({ action: "edit", id: item.id, revision: editing.revision, text: editing.text });
    }
</script>

{#if post}
    {@const shown = post}
    <div
        class="bkt-card"
        class:waiting={post.status === "pending"}
        class:accepted={post.status === "approved"}
        data-testid="teamPost"
    >
        <div class="heading">
            <div>
                <strong>{t.postOn({ app: post.app })}</strong>
                <div class="bkt-note">
                    <bdi>{post.account}</bdi>{#if post.scheduledAt} · {when(post.scheduledAt, $locale, true)}{/if}
                </div>
            </div>
            <small role="status">{labels[post.status]}</small>
        </div>
        {#if preview}<img src={preview} alt={t.postOn({ app: post.app })} />{/if}
        {#if editing}
            <textarea
                class="bkt-field"
                rows="3"
                maxlength="4000"
                bind:value={editing.text}
                aria-label={t.changePost()}
                dir="auto"
            />
            <div class="bkt-actions">
                <button
                    type="button"
                    class="bkt-pill bkt-yes"
                    on:click={() => change(shown)}
                    disabled={$posts.busy || !editing.text.trim() || editing.text === post.text}>{t.save()}</button
                >
                <button type="button" class="bkt-pill" on:click={() => (editing = undefined)} disabled={$posts.busy}
                    >{t.noPost()}</button
                >
            </div>
        {:else}
            <div class="bkt-words" dir="auto">{post.text}</div>
            {#if post.approvedAt && post.approvedBy}
                <span class="signed">{t.saidYes({ name: post.approvedBy, time: when(post.approvedAt, $locale) })}</span>
            {:else if runs && post.status === "pending"}
                <span class="bkt-note">{t.exactPost()} {runners ? t.othersYes({ names: runners }) : ""}</span>
            {/if}
            {#if mayStop}
                <div class="bkt-actions">
                    {#if runs && post.status === "pending"}
                        <button
                            type="button"
                            class="bkt-pill bkt-yes"
                            on:click={() => decide(shown, "approve")}
                            disabled={$posts.busy || (!!post.imageEventId && !preview) || app?.post === "off"}
                            >{t.yesPost()}</button
                        >
                    {:else if runs && post.status === "paused" && app && !app.needsSignIn && app.post !== "off"}
                        <button
                            type="button"
                            class="bkt-pill bkt-yes"
                            on:click={() => decide(shown, "takeOver")}
                            disabled={$posts.busy}>{t.takeOverPost()}</button
                        >
                    {/if}
                    {#if mayChange}
                        <button
                            type="button"
                            class="bkt-pill"
                            on:click={() => (editing = { revision: shown.revision, text: shown.text })}
                            disabled={$posts.busy}>{t.changePost()}</button
                        >
                    {/if}
                    <button type="button" class="bkt-pill" on:click={() => decide(shown, "stop")} disabled={$posts.busy}
                        >{post.status === "pending" ? t.noPost() : t.stopPost()}</button
                    >
                </div>
            {/if}
        {/if}
    </div>
{:else if $posts.failed}
    <button type="button" class="bkt-link" on:click={posts.refresh}>{$LL.chat.brick.tryAgain()}</button>
{/if}

<style>
    .bkt-card {
        background: #100e19;
    }
    .heading {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
    }
    .waiting {
        border-color: rgba(239, 183, 66, 0.55);
    }
    .waiting small {
        color: #f9ce6e;
    }
    .accepted {
        border-color: rgba(129, 232, 179, 0.5);
    }
    .accepted small,
    .signed {
        color: #94efbf;
    }
    .signed {
        font-size: 13px;
    }
    img {
        max-width: 100%;
        max-height: 50vh;
        width: 100%;
        object-fit: contain;
        border-radius: 12px;
    }
</style>
