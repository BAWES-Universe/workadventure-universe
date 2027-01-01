<script lang="ts">
    import { onDestroy } from "svelte";
    import { get } from "svelte/store";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { fill, libraryWords } from "../../../i18n/library";
    import type { TeamCopyCoWebsite } from "../../WebRtc/CoWebsite/TeamCopyCoWebsite";
    import { fetchTeams, openItem, type LibraryOpened } from "../../Artifacts/Library/api";
    import { markSeen } from "../../Artifacts/Library/state";
    import TeamCopyStage from "../../Artifacts/Library/TeamCopyStage.svelte";
    import TeamBadge from "../../Artifacts/Library/TeamBadge.svelte";
    import { artifactBadge } from "../../Artifacts/artifactBadge";
    import { artifactKindOf } from "../../Artifacts/artifactCard";
    import { brickCalled } from "../../Artifacts/artifactCredit";
    import OpenHereRow from "../EmbedScreens/OpenHereRow.svelte";
    import OpenHereItemIcon from "../EmbedScreens/OpenHereItemIcon.svelte";
    import { IconAlertTriangle, IconLoader, IconLock } from "@wa-icons";

    export let actualCowebsite: TeamCopyCoWebsite;
    export let visible: boolean;

    const { teamId, itemId } = actualCowebsite;
    const versionStore = actualCowebsite.version;
    const summaryStore = actualCowebsite.summary;

    /** `left`: they were in the team when this window last asked. `members`: they were never seen to be. `gone`: taken out of the Library. */
    let state: "opening" | "ready" | "closed" | "left" | "members" | "gone" | "offline" = "opening";
    let opened: LibraryOpened | undefined;
    let teamName = $summaryStore.team;
    let wasMember = false;
    let turn = 0;
    /** The version last asked for; null before the first question (undefined means the team's newest). */
    let shownVersion: number | undefined | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    $: words = libraryWords($locale);
    $: rtl = $locale.startsWith("ar");
    $: refused = state === "left" || state === "members" || state === "gone";
    $: title = refused ? words.cantOpen : opened?.version.title ?? $summaryStore.title;
    $: line =
        refused || !opened
            ? undefined
            : fill(words.teamLine, {
                  name: opened.item.addedByName,
                  maker: brickCalled(opened.item.makerName),
              });
    $: badge = artifactBadge(artifactKindOf(opened?.item.kind ?? $summaryStore.kind), $LL);
    // Another version was asked for from the Library
    $: if ($versionStore !== shownVersion) void load($versionStore);

    function close() {
        clearTimeout(timer);
        opened = undefined;
    }

    /** Is the person still in the team? Its name is learnt on the way. */
    async function member(): Promise<boolean> {
        const answer = await fetchTeams();
        const team = answer.teams.find((t) => t.id === teamId);
        const left = answer.left.find((t) => t.id === teamId);
        teamName = team?.name ?? left?.name ?? teamName;
        if (team) wasMember = true;
        else if (left) wasMember = true;
        return !!team;
    }

    function refuse() {
        close();
        state = wasMember && teamName ? "left" : "members";
        summaryStore.update((summary) => ({ ...summary, title: words.cantOpen, kind: "" }));
    }

    async function load(version: number | undefined) {
        shownVersion = version;
        const request = ++turn;
        close();
        state = "opening";
        try {
            // Asked first: someone who is not in the team gets no title and no picture
            if (!(await member())) {
                if (request === turn) refuse();
                return;
            }
            const result = await openItem(itemId, version);
            if (request !== turn) return;
            opened = result;
            state = "ready";
            // Only the latest version clears its dot: an old one read from the history leaves it
            if (result.version.number === result.item.latestVersion) markSeen(result.item);
            summaryStore.set({ title: result.version.title, kind: result.item.kind, team: teamName });
            expire(result.version.urlExpiresAt);
        } catch (error) {
            const status = (error as { status?: number })?.status;
            if (request !== turn) return;
            if (status === 404) {
                // Gone for everyone, or only for this person: ask which
                const still = await member().catch(() => false);
                if (request !== turn) return;
                if (still) state = "gone";
                else refuse();
            } else if (status === 401 || status === 403) refuse();
            else state = "offline";
        }
    }

    /**
     * An opening is for an hour: a page's address runs out then, and a text document, which has none, goes at the same time.
     * Nothing of the team's stays on a screen left open.
     */
    function expire(at: string | undefined) {
        clearTimeout(timer);
        const left = at ? Date.parse(at) - Date.now() : 60 * 60_000;
        timer = setTimeout(() => {
            opened = opened && { ...opened, version: { ...opened.version, url: null, content: null } };
            state = "closed";
        }, Math.max(0, left));
    }

    /** Coming back to the window: someone removed a moment ago stops seeing it. If that cannot be asked, it comes down too. */
    function recheck() {
        if (document.hidden || !visible || state !== "ready") return;
        const request = turn;
        void member()
            .then((still) => {
                if (request === turn && !still) refuse();
            })
            .catch(() => {
                if (request !== turn) return;
                close();
                state = "offline";
            });
    }
    let wasVisible = visible;
    $: if (visible !== wasVisible) {
        wasVisible = visible;
        recheck();
    }
    onDestroy(() => {
        turn++;
        clearTimeout(timer);
    });
    // Opened again after a newer version landed: what is on screen, or still on its way, may be the old one
    onDestroy(
        actualCowebsite.newest.subscribe((newest) => {
            if (get(versionStore) === undefined && newest > (opened?.version.number ?? 0)) void load(undefined);
        })
    );
</script>

<svelte:window on:focus={recheck} />
<svelte:document on:visibilitychange={recheck} />

<div class="team-copy ph-no-capture" class:hidden={!visible} data-testid="teamCopyPanel" dir={rtl ? "rtl" : "ltr"}>
    <OpenHereRow name={title} {line}>
        <span slot="icon"
            >{#if !refused}<OpenHereItemIcon {badge} />{/if}</span
        >
    </OpenHereRow>
    {#if state === "ready" || state === "closed"}
        <div class="bar" role="status">
            <TeamBadge name={teamName} size={20} />
            <span>{state === "closed" ? words.reopenBar : fill(words.teamBar, { team: teamName })}</span>
            {#if state === "closed"}
                <button type="button" data-testid="teamCopyReopen" on:click={() => load($versionStore)}
                    >{words.reopen}</button
                >
            {/if}
        </div>
    {/if}
    <div class="stage">
        {#if state === "ready" && opened}
            <TeamCopyStage
                kind={opened.item.kind}
                url={opened.version.url}
                content={opened.version.content}
                title={opened.version.title}
                frameTitle={$LL.chat.artifacts.frameTitle({
                    title: opened.version.title,
                    by: $LL.chat.artifacts.by({ maker: brickCalled(opened.item.makerName) }),
                })}
            />
        {:else if state === "opening"}
            <div class="state" role="status"><IconLoader font-size="28" class="spin" /></div>
        {:else if state === "left" || state === "members"}
            <div class="state" role="alert" data-testid="teamCopyRefused">
                <IconLock font-size="34" />
                <b>{state === "left" ? fill(words.leftTitle, { team: teamName }) : words.membersOnly}</b>
                <span>{state === "left" ? fill(words.leftBody, { team: teamName }) : words.membersOnlyBody}</span>
            </div>
        {:else if state === "gone"}
            <div class="state" role="alert" data-testid="teamCopyGone">
                <IconLock font-size="34" />
                <b>{words.cantOpen}</b>
                <span>{words.gone}</span>
            </div>
        {:else if state === "offline"}
            <div class="state" role="alert">
                <IconAlertTriangle font-size="28" />
                <b>{$LL.chat.artifacts.cantReach()}</b>
                <button type="button" on:click={() => load($versionStore)}>{$LL.chat.artifacts.tryAgain()}</button>
            </div>
        {/if}
    </div>
</div>

<style>
    .team-copy {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        color: #fff;
        font-family: "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    .hidden {
        display: none;
    }
    .bar {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
        padding: 8px 12px;
        font-size: 13px;
        background: #8629fc1f;
        border-bottom: 1px solid #ffffff1a;
    }
    .bar span {
        flex: 1;
        min-width: 0;
    }
    button {
        min-height: 36px;
        margin: 0;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        background: linear-gradient(135deg, #8629fc, #4156f6);
        color: #fff;
        font: inherit;
        font-weight: 700;
        cursor: pointer;
    }
    .stage {
        position: relative;
        flex: 1;
        min-height: 0;
        background: #0a0814;
        overflow: auto;
    }
    .state {
        height: 100%;
        min-height: 160px;
        box-sizing: border-box;
        padding: 24px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 10px;
        text-align: center;
        color: rgba(255, 255, 255, 0.75);
    }
    .state b {
        color: #fff;
        font-size: 16px;
    }
    .state span {
        max-width: 36ch;
        font-size: 14px;
    }
    .state :global(.spin) {
        animation: team-copy-spin 1s linear infinite;
    }
    @keyframes team-copy-spin {
        to {
            transform: rotate(360deg);
        }
    }
    @media (prefers-reduced-motion: reduce) {
        .state :global(.spin) {
            animation: none;
        }
    }
</style>
