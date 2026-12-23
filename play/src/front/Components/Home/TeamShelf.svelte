<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import type { LibraryItem, LibraryTeam } from "../../Artifacts/Library/api";
    import { fetchTeams, listItems } from "../../Artifacts/Library/api";
    import LibraryCover from "../../Artifacts/Library/LibraryCover.svelte";
    import { openTeamCopy } from "../../Artifacts/Library/open";
    import { defaultTeam, libraryChanges, markSeen } from "../../Artifacts/Library/state";
    import { homeUniverseStore } from "../../Home/HomeUniverse";
    import StillWoka from "./StillWoka.svelte";

    /** What a team of yours shares, newest first: the way to its Library, which is on its universe's own page. */

    const SHOWN = 8;

    let team: LibraryTeam | undefined;
    let items: LibraryItem[] = [];
    let reads = 0;

    async function read() {
        const mine = ++reads;
        const { teams } = await fetchTeams();
        const chosen = defaultTeam(teams);
        const page = chosen ? await listItems(chosen.id, {}) : undefined;
        if (mine !== reads) return;
        team = chosen;
        items = (page?.items ?? []).filter((item) => !item.withdrawn).slice(0, SHOWN);
    }

    onMount(() => {
        // Read at once, and again when something is added or changed here.
        const unsubscribe = libraryChanges.subscribe(() => {
            read().catch((error: unknown) => console.info("Could not read what your team shares", error));
        });
        return () => {
            reads++;
            unsubscribe();
        };
    });

    function open(item: LibraryItem) {
        if (!team) return;
        markSeen(item);
        openTeamCopy(team.id, item.id, undefined, { title: item.title, kind: item.kind });
    }
</script>

{#if team && items.length > 0}
    <section aria-label={$LL.home.discover.teams()} data-testid="teamShelf">
        <div class="uh-sh">
            <h3>{$LL.home.discover.teams()}</h3>
            <button type="button" on:click={() => team && homeUniverseStore.open(team, "library")}>{team.name}</button>
        </div>
        <div class="uh-shelf">
            {#each items as item (item.id)}
                <button type="button" class="thing" data-testid="teamThing" on:click={() => open(item)}>
                    <LibraryCover title={item.title} kind={item.kind} />
                    <span class="uh-t1" dir="auto">{item.title}</span>
                    <span class="uh-t2 by"
                        >{#if item.addedByWoka?.length}<StillWoka layers={item.addedByWoka} scale={0.75} />{/if}<bdi
                            >{item.addedByName}</bdi
                        ></span
                    >
                </button>
            {/each}
        </div>
    </section>
{/if}

<style>
    :global(.uh) .thing {
        flex: none;
        width: 156px;
        border-radius: 14px;
    }
    .thing .uh-t1 {
        margin-top: 8px;
        font-size: 14.5px;
    }
    .thing .by {
        display: flex;
        align-items: center;
        gap: 5px;
        min-height: 24px;
        font-size: 12.5px;
    }
    .thing .by bdi {
        overflow: hidden;
        text-overflow: ellipsis;
    }
</style>
