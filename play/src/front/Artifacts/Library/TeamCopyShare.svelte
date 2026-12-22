<script lang="ts">
    import { onDestroy } from "svelte";
    import { locale } from "../../../i18n/i18n-svelte";
    import { fill, libraryWords } from "../../../i18n/library";
    import { wordsFor } from "../../../i18n/dailyPublishing";
    import type { ArtifactChat } from "../ArtifactApi";
    import { receipt } from "../DailyPublishing/calendar";
    import {
        addCopy,
        checkCopy,
        codeOf,
        fetchTeams,
        listShelves,
        type Check,
        type LibraryShelf,
        type LibraryTeam,
    } from "./api";
    import { openTeamCopy } from "./open";
    import { defaultTeam, libraryChanged, libraryChanges, rememberTeam, showLibrary } from "./state";
    import { whenWords } from "./when";
    import Sheet from "./Sheet.svelte";
    import LibraryCover from "./LibraryCover.svelte";
    import TeamCopyUpdate from "./TeamCopyUpdate.svelte";
    import { IconAlertTriangle, IconCheck } from "@wa-icons";

    /**
     * The team Library's part of Share: give a team its own copy of the version on show, or send a newer one to the copy it
     * has. Shown only to a person in a team, and only what the server says can be done.
     */
    export let artifactId: string;
    export let chat: ArtifactChat | undefined;
    export let version: number;
    export let title: string;
    export let kind: string;
    export let makerName: string;
    export let editedAt: string | undefined = undefined;

    let teams: LibraryTeam[] = [];
    let teamId: string | undefined;
    let check: Check | undefined;
    let shelves: LibraryShelf[] = [];
    let shelfId = "";
    let sheet: "add" | "update" | undefined;
    let done: { line: string; action: string | undefined; open: () => void } | undefined;
    let busy = false;
    let failed = "";
    let turn = 0;

    $: words = libraryWords($locale);
    $: rtl = $locale.startsWith("ar");
    $: team = teams.find((t) => t.id === teamId);
    $: void load(artifactId, version, $libraryChanges);
    onDestroy(() => turn++);

    async function load(_artifactId: string, _version: number, _changes: number) {
        const request = ++turn;
        check = undefined;
        try {
            const answer = await fetchTeams(artifactId);
            if (request !== turn) return;
            teams = answer.teams;
            const chosen = teams.find((t) => t.id === teamId) ?? defaultTeam(teams);
            teamId = chosen?.id;
            if (chosen) await ask(chosen.id, request);
        } catch {
            // Share works without the Library
        }
    }

    async function ask(id: string, request: number) {
        const answer = await checkCopy(id, artifactId, version);
        if (request !== turn) return;
        check = answer;
        shelves = [];
        shelfId = "";
        if (answer.action === "add" && answer.you.organize) {
            const list = await listShelves(id).catch(() => undefined);
            if (request !== turn || !list) return;
            shelves = list.shelves;
            shelfId = shelves.find((s) => s.kind === "start_here")?.id ?? "";
        }
    }

    function choose(event: Event) {
        const id = (event.currentTarget as HTMLSelectElement).value;
        teamId = id;
        rememberTeam(id);
        done = undefined;
        failed = "";
        check = undefined;
        const request = ++turn;
        ask(id, request).catch(() => undefined);
    }

    async function add() {
        if (!team || busy) return;
        busy = true;
        failed = "";
        const to = team;
        const shelf = shelves.find((s) => s.id === shelfId);
        try {
            const written = await addCopy(to.id, artifactId, version, shelfId || undefined);
            sheet = undefined;
            const earned = !!written.dayEarned && !!written.localDate;
            const itemId = written.item.id;
            const open = earned ? () => openTeamCopy(to.id, itemId) : () => showLibrary(to.id);
            const said = receipt({ destination: "team", team: to.name, open }, earned, wordsFor($locale));
            done = {
                line: earned
                    ? said.line
                    : shelf
                    ? fill(words.addedToShelf, {
                          team: to.name,
                          shelf: shelf.kind === "start_here" ? words.startHere : shelf.name,
                      })
                    : said.line,
                action: said.action,
                open,
            };
            // Loaded on use, as Discover does: the window's gallery would otherwise load with every App.
            void import("../DailyPublishing/window").then(({ showSharingResult }) =>
                showSharingResult({ destination: "team", team: to.name, open }, earned ? written.localDate : undefined)
            );
            libraryChanged();
        } catch (error) {
            const code = codeOf(error);
            if (code === "shelf_full") failed = words.shelfFull;
            else if (["no_authority", "already_in_library", "already_current", "library_full"].includes(code ?? "")) {
                sheet = undefined;
                libraryChanged();
            } else failed = words.actionFailed;
        } finally {
            // eslint-disable-next-line require-atomic-updates -- A second tap returns until this one finishes
            busy = false;
        }
    }

    const toLibrary = () => showLibrary(teamId);
</script>

{#if team && check}
    <div class="team-box" data-testid="teamCopyBox" dir={rtl ? "rtl" : "ltr"}>
        <b>{fill(words.teamBox, { team: team.name })}</b>
        {#if teams.length > 1 && check.action !== "add"}
            <select aria-label={words.team} value={teamId} on:change={choose}>
                {#each teams as option (option.id)}<option value={option.id}>{option.name}</option>{/each}
            </select>
        {/if}
        {#if done}
            <small role="status">{done.line}</small>
            {#if done.action}<button type="button" class="link" on:click={done.open}>{done.action}</button>{/if}
        {:else if check.action === "add"}
            <small>{fill(words.teamBoxHelp, { team: team.name })}</small>
            <button type="button" class="go" data-testid="teamCopyAdd" on:click={() => (sheet = "add")}
                >{words.addCopy}</button
            >
        {:else if check.action === "update"}
            {#if team.copy}
                <small>{fill(words.from, { when: whenWords(team.copy.updatedAt, $locale, words, true) })}</small>
            {/if}
            <button type="button" class="go" data-testid="teamCopyUpdate" on:click={() => (sheet = "update")}
                >{words.updateCopy}</button
            >
        {:else if check.reason === "no_authority"}
            <small class="warn"
                ><b>{words.refusedTitle}</b>
                {fill(words.refusedBody, { team: team.name })}
                {words.refusedTip}</small
            >
        {:else}
            <small
                >{fill(
                    check.reason === "already_current"
                        ? words.hasVersion
                        : check.reason === "already_in_library" || check.reason === "maker_only"
                        ? words.inLibrary
                        : check.reason === "library_full"
                        ? words.full
                        : words.cantAdd,
                    { team: team.name }
                )}</small
            >
            {#if check.reason === "already_current" || check.reason === "already_in_library"}
                <button type="button" class="link" on:click={toLibrary}>{wordsFor($locale).there}</button>
            {/if}
        {/if}
    </div>
{/if}

{#if sheet === "add" && team && check?.action === "add"}
    <Sheet title={words.addTitle} {rtl} on:close={() => (sheet = undefined)}>
        <div class="thumb">
            <LibraryCover {title} {kind} small />
            <div>
                <b dir="auto">{title}</b>
                <small
                    >{editedAt
                        ? fill(words.edited, {
                              number: version.toLocaleString($locale),
                              when: whenWords(editedAt, $locale, words, true),
                          })
                        : fill(words.version, { number: version.toLocaleString($locale) })}</small
                >
            </div>
        </div>
        {#if teams.length > 1}
            <label class="fact">
                <small>{words.team}</small>
                <select value={teamId} on:change={choose}>
                    {#each teams as option (option.id)}<option value={option.id}>{option.name}</option>{/each}
                </select>
            </label>
        {/if}
        <div class="fact">
            <small>{words.whoTitle}</small>
            <span>{fill(words.who, { team: team.name, count: team.members.toLocaleString($locale) })}</span>
        </div>
        {#if shelves.length}
            <label class="fact">
                <small>{words.shelf}</small>
                <select bind:value={shelfId}>
                    {#each shelves as option (option.id)}
                        <option value={option.id}>{option.kind === "start_here" ? words.startHere : option.name}</option
                        >
                    {/each}
                    <option value="">{words.noShelf}</option>
                </select>
            </label>
        {/if}
        <p class="good">
            <IconCheck font-size="16" /><span>{fill(words.keepNote, { team: team.name })}</span>
        </p>
        <p class="warn"><IconAlertTriangle font-size="16" /><span>{words.warning}</span></p>
        <p class="quiet">{fill(words.notCarried, { maker: makerName })}</p>
        {#if failed}<p role="alert">{failed}</p>{/if}
        <div class="acts">
            <button type="button" on:click={() => (sheet = undefined)}>{words.cancel}</button>
            <button type="button" class="go" data-testid="teamCopyConfirm" disabled={busy} on:click={add}
                >{words.addCopy}</button
            >
        </div>
    </Sheet>
{:else if sheet === "update" && team && check?.action === "update" && check.itemId}
    <TeamCopyUpdate
        {artifactId}
        {chat}
        itemId={check.itemId}
        teamName={team.name}
        {version}
        teamVersion={check.teamVersion}
        sourceVersion={team.copy?.sourceVersion}
        updatedAt={team.copy?.updatedAt}
        {title}
        {kind}
        {makerName}
        on:close={() => (sheet = undefined)}
        on:updated={() => {
            sheet = undefined;
            if (team) done = { line: fill(words.updated, { team: team.name }), action: undefined, open: toLibrary };
        }}
    />
{/if}

<style>
    .team-box {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-top: 8px;
        padding: 10px 12px;
        border-radius: 14px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: rgba(255, 255, 255, 0.04);
        overflow-wrap: anywhere;
    }
    .team-box > b {
        font-size: 13px;
    }
    small {
        font-size: 12.5px;
        line-height: 1.4;
        color: rgba(255, 255, 255, 0.7);
    }
    small.warn {
        display: block;
        color: #fef3c7;
    }
    small.warn b {
        display: block;
    }
    select {
        width: 100%;
        margin: 0;
        padding: 6px 8px;
        border-radius: 10px;
        border: 1px solid rgba(255, 255, 255, 0.16);
        background: #1a1726;
        color: #fff;
        font: inherit;
        font-size: 13px;
        appearance: auto;
        color-scheme: dark;
    }
    button {
        margin: 0;
        font: inherit;
        cursor: pointer;
    }
    .go {
        min-height: 40px;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        background: linear-gradient(135deg, #8629fc, #4156f6);
        color: #fff;
        font-weight: 700;
    }
    .link {
        align-self: flex-start;
        padding: 4px 0;
        border: 0;
        background: none;
        color: #a5b4fc;
        font-weight: 700;
    }
</style>
