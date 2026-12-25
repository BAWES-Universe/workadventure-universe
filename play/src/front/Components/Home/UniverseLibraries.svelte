<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import type { LibraryTeam } from "../../Artifacts/Library/api";
    import { fetchTeams } from "../../Artifacts/Library/api";
    import { libraryChanges } from "../../Artifacts/Library/state";
    import { homeUniverseStore } from "../../Home/HomeUniverse";
    import Badge from "./Badge.svelte";
    import { IconChevronRight } from "@wa-icons";

    /** The way to the Library of each universe you are in. What is in it is read there, and only there. */

    let universes: LibraryTeam[] = [];
    let reads = 0;

    async function read() {
        const mine = ++reads;
        const { teams } = await fetchTeams();
        if (mine === reads) universes = teams;
    }

    onMount(() => {
        // Read at once, and again when a Library here changes: leaving a universe takes its line away.
        const unsubscribe = libraryChanges.subscribe(() => {
            read().catch((error: unknown) => console.info("Could not read which Libraries are yours", error));
        });
        return () => {
            reads++;
            unsubscribe();
        };
    });
</script>

{#if universes.length > 0}
    <section aria-label={$LL.home.discover.universes()} data-testid="universeLibraries">
        <div class="uh-sh"><h3>{$LL.home.discover.universes()}</h3></div>
        <div class="uh-box">
            {#each universes as universe (universe.id)}
                <button
                    type="button"
                    class="uh-row k"
                    data-testid="openUniverseLibrary"
                    on:click={() => homeUniverseStore.open(universe, "library")}
                >
                    <Badge id={universe.id} name={universe.name} />
                    <span class="uh-grow">
                        <span class="uh-t1"><bdi>{universe.name}</bdi></span>
                        <span class="uh-t2">{$LL.home.discover.openLibrary()}</span>
                    </span>
                    <IconChevronRight font-size="18" class="rtl:-scale-x-100" aria-hidden="true" />
                </button>
            {/each}
        </div>
    </section>
{/if}
