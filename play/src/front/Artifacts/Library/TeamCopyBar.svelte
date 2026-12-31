<script lang="ts">
    import { onDestroy } from "svelte";
    import { locale } from "../../../i18n/i18n-svelte";
    import { fill, libraryWords } from "../../../i18n/library";
    import type { ArtifactChat } from "../ArtifactApi";
    import { checkCopy, fetchTeams, type LibraryTeam } from "./api";
    import { libraryChanges } from "./state";
    import { whenWords } from "./when";
    import TeamBadge from "./TeamBadge.svelte";
    import TeamCopyUpdate from "./TeamCopyUpdate.svelte";

    /** Says, to whoever added a team copy, that their own work has moved on since, and offers to send the newer version. */
    export let artifactId: string;
    export let chat: ArtifactChat | undefined;
    export let version: number;
    export let title: string;
    export let kind: string;
    export let makerName: string;
    /** Publish has newer changes waiting and takes a following Library with it: that one is not offered its own update. */
    export let coveredByPublish = false;

    let team: LibraryTeam | undefined;
    let teamVersion: number | undefined;
    let open = false;
    let turn = 0;

    $: words = libraryWords($locale);
    $: void look(artifactId, version, $libraryChanges, coveredByPublish);
    onDestroy(() => turn++);

    async function look(_artifactId: string, _version: number, _changes: number, covered: boolean) {
        const request = ++turn;
        team = undefined;
        try {
            const { teams } = await fetchTeams(artifactId);
            const behind = teams.find(
                (t) =>
                    t.copy?.mine &&
                    !(covered && t.copy.follows) &&
                    t.copy.sourceVersion !== null &&
                    t.copy.sourceVersion < version
            );
            if (request !== turn || !behind) return;
            // Offered only when the server would take it: someone else may have asked for a change since
            const answer = await checkCopy(behind.id, artifactId, version);
            if (request !== turn || answer.action !== "update") return;
            teamVersion = answer.teamVersion;
            team = behind;
        } catch {
            // The window works without the Library
        }
    }
</script>

{#if team?.copy}
    <div class="bar" data-testid="teamCopyBar">
        <TeamBadge name={team.name} size={20} />
        <span>{fill(words.newerBar, { when: whenWords(team.copy.updatedAt, $locale, words, true) })}</span>
        <button type="button" on:click={() => (open = true)}>{words.updateCopy}</button>
    </div>
    {#if open}
        <TeamCopyUpdate
            {artifactId}
            {chat}
            itemId={team.copy.itemId}
            teamName={team.name}
            {version}
            {teamVersion}
            sourceVersion={team.copy.sourceVersion}
            updatedAt={team.copy.updatedAt}
            {title}
            {kind}
            {makerName}
            on:close={() => (open = false)}
            on:updated={() => (open = false)}
        />
    {/if}
{/if}

<style>
    .bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        padding: 8px 12px;
        font-size: 13px;
        color: #fff;
        background: rgba(134, 41, 252, 0.12);
        border-bottom: 1px solid rgba(255, 255, 255, 0.1);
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
</style>
