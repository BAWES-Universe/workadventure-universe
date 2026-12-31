<script lang="ts">
    import { onDestroy } from "svelte";
    import type { Words } from "../../../i18n/dailyPublishing";
    import { loadTeam, type Personal, type Team } from "./api";
    import { label, weekFor } from "./calendar";
    export let me: Personal;
    export let words: Words;
    export let locale: string;
    export let openTeamCopy: ((teamId: string, copyId: string, version: number) => void) | undefined = undefined;
    export let teamId: string;
    let team: Team | undefined;
    let failed = false;
    let turn = 0;
    async function show(id: string) {
        const req = ++turn;
        team = undefined;
        failed = false;
        if (!id) return;
        try {
            const result = await loadTeam(id, me.account);
            if (req === turn && result.teamId === id) team = result;
        } catch {
            if (req === turn) failed = true;
        }
    }
    $: void show(teamId);
    onDestroy(() => {
        turn++;
    });
    $: week = team ? weekFor(team.today) : [];
    const num = (n: number, lang: string) => n.toLocaleString(lang);
</script>

<section>
    <h3>{words.activity}</h3>
    {#if me.teams.length}
        <select bind:value={teamId} aria-label={words.choose}>
            {#each me.teams as group (group.id)}
                <option value={group.id}>{group.name}</option>
            {/each}
        </select>
    {:else}<p>{words.noTeam}</p>{/if}
    {#if failed}
        <p role="alert">{words.failed} <button type="button" on:click={() => show(teamId)}>{words.retry}</button></p>
    {:else if team}
        {@const month = team.today.slice(0, 7)}
        {#each team.members as member (member.id)}
            <details>
                <summary
                    ><b dir="auto">{member.name}</b>
                    {#if member.days.some((day) => day.date === team?.today)}<em>{words.savedToday}</em>{/if}
                    <span
                        >{words.week}
                        {num(member.days.filter((day) => week.includes(day.date)).length, locale)} · {words.month}
                        {num(member.days.filter((day) => day.date.startsWith(month)).length, locale)} · {words.streak}
                        {num(member.streak, locale)}{#if member.points !== null}
                            · {words.points} {num(member.points, locale)}{/if}</span
                    >
                </summary>
                {#each [...member.days].reverse() as day (day.date)}
                    <details class="day">
                        <summary>{label(day.date, locale, { dateStyle: "medium" })}</summary>
                        {#each day.items as item (item.artifactId + ":" + item.version)}
                            {#if item.teamCopyId && openTeamCopy}
                                <button
                                    type="button"
                                    on:click={() =>
                                        item.teamCopyId && openTeamCopy?.(teamId, item.teamCopyId, item.version)}
                                    >{item.title}</button
                                >
                            {:else}
                                <p dir="auto">{item.title}</p>
                            {/if}
                        {:else}<p>{words.inaccessible}</p>{/each}
                    </details>
                {:else}<p>{words.unavailable}</p>{/each}
            </details>
        {:else}<p>{words.noTeam}</p>{/each}
    {/if}
</section>

<style>
    section {
        font-size: 14px;
        overflow-wrap: anywhere;
    }
    h3 {
        font-size: 16px;
        margin: 12px 0;
    }
    select,
    button {
        width: 100%;
        text-align: start;
        border-radius: 12px;
        background: #242036;
        color: white;
        padding: 10px;
        border: 1px solid #504561;
        font: inherit;
    }
    details {
        padding: 12px 4px;
        border-bottom: 1px solid #302b41;
    }
    summary {
        cursor: pointer;
    }
    .day {
        margin-inline-start: 12px;
    }
    em {
        color: #8ae6c5;
        font-style: normal;
        margin-inline-start: 12px;
    }
    span,
    p {
        display: block;
        color: #c6c0d9;
        font-size: 13px;
        margin: 6px 0;
    }
</style>
