<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import PanelHeader from "../../../Components/MapEditor/EditMode/PanelHeader.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import PersonLine from "./PersonLine.svelte";
    import {
        parseCandidates,
        parsePeople,
        type BrickPart,
        type BrickPeople,
        type Candidate,
        type Candidates,
    } from "./Team";
    import { IconX } from "@wa-icons";
    import "./team.css";

    /**
     * Share a Brick, and add to it later (mock 22 Dec, "Share Social Brick"): friends and people in the person's
     * universes, each picked as "Uses it" or "Runs it", or everyone in a universe; what goes with the Brick and what
     * stays theirs; then Share. Nobody is added before that tap.
     */
    export let brickId: string;
    export let brickName: string;
    /** Nobody else is in it yet: the page says so, and its button says Share. */
    export let first: boolean;
    /** The AI key it runs on is lent somewhere: the people added are answered on it there. */
    export let keyLent = false;
    /** The person adding is the one who holds it: only their Apps are on it. */
    export let holder = false;
    export let onBack: () => void;
    export let onDone: (people: BrickPeople | undefined) => void;

    let candidates: Candidates | undefined;
    let failed = false;
    let saveFailed = false;
    let saving = false;
    let query = "";
    let asked = 0;
    let picked = new Map<string, { part: BrickPart; person: Candidate }>();
    let universeId: string | undefined;

    $: t = $LL.chat.brick.team;
    // Those picked stay listed while the person looks for someone else
    $: shown = [
        ...[...picked.values()].map((one) => one.person),
        ...(candidates?.people ?? []).filter((person) => !picked.has(person.uuid)),
    ];
    $: universe = candidates?.universes.find((one) => one.universeId === universeId);

    async function load() {
        const mine = ++asked;
        failed = false;
        try {
            const read = parseCandidates(await botApiService.getBrickCandidates(brickId, query.trim()));
            if (mine === asked) candidates = read;
        } catch (error) {
            console.warn("Could not read who can be added to a Brick", error);
            if (mine === asked) failed = true;
        }
    }

    function pick(person: Candidate, part: BrickPart) {
        picked = new Map(picked).set(person.uuid, { part, person });
    }

    function unpick(uuid: string) {
        const next = new Map(picked);
        next.delete(uuid);
        picked = next;
    }

    async function share() {
        if (saving || (picked.size === 0 && !universeId)) return;
        saving = true;
        saveFailed = false;
        try {
            const answer = await botApiService.addBrickPeople(brickId, {
                people: [...picked].map(([uuid, one]) => ({ uuid, part: one.part })),
                ...(universeId ? { universeId } : {}),
            });
            onDone(parsePeople(answer));
        } catch (error) {
            console.warn("Could not add people to a Brick", error);
            saveFailed = true;
        } finally {
            // Only one of these runs at a time: the guard above returns while it is true
            // eslint-disable-next-line require-atomic-updates
            saving = false;
        }
    }

    onMount(() => {
        load().catch((error) => console.error(error));
    });
</script>

<div class="bkt flex h-full min-h-0 flex-col" data-testid="brickShare">
    <PanelHeader
        title={first ? t.shareTitle({ name: brickName }) : t.addPeople()}
        subtitle={first ? t.onlyYoursNow() : brickName}
        {onBack}
        backLabel={$LL.chat.brick.backToBricks()}
        canHide={false}
    />
    <div class="bkt-scroll">
        {#if failed}
            <p class="bkt-note bkt-bad">{t.loadFailed()}</p>
            <button type="button" class="bkt-link" on:click={load}>{$LL.chat.brick.tryAgain()}</button>
        {:else if !candidates}
            <p class="bkt-note">{$LL.chat.brick.loading()}</p>
        {:else}
            {#if candidates.people.length > 8 || query}
                <input
                    class="bkt-field"
                    type="search"
                    bind:value={query}
                    on:input={load}
                    placeholder={t.search()}
                    aria-label={t.search()}
                    data-testid="brickShareSearch"
                />
            {/if}
            {#if shown.length === 0 && !query}
                <p class="bkt-note" data-testid="brickShareNobody">{t.nobody()}</p>
            {/if}
            {#each shown as person (person.uuid)}
                <PersonLine
                    name={person.name}
                    textures={person.textures}
                    line={person.friend ? t.friend() : t.inUniverse({ universe: person.universe ?? "" })}
                >
                    {#if picked.has(person.uuid)}
                        <button
                            type="button"
                            class="bkt-pill"
                            data-testid="brickSharePart"
                            disabled={saving}
                            on:click={() => pick(person, picked.get(person.uuid)?.part === "runs" ? "uses" : "runs")}
                            >{picked.get(person.uuid)?.part === "runs" ? t.runsIt() : t.usesIt()}</button
                        >
                        <button
                            type="button"
                            class="bkt-x"
                            disabled={saving}
                            aria-label={t.takeOff({ name: person.name })}
                            on:click={() => unpick(person.uuid)}><IconX font-size="16" /></button
                        >
                    {:else}
                        <button
                            type="button"
                            class="bkt-pill"
                            data-testid="brickShareAdd"
                            disabled={saving}
                            on:click={() => pick(person, "uses")}>{t.add()}</button
                        >
                    {/if}
                </PersonLine>
            {/each}
            {#if universe}
                <PersonLine name={t.everyoneOf({ universe: universe.name })} line={t.everyoneLine()}>
                    <button
                        type="button"
                        class="bkt-x"
                        disabled={saving}
                        aria-label={t.takeOff({ name: universe.name })}
                        on:click={() => (universeId = undefined)}><IconX font-size="16" /></button
                    >
                </PersonLine>
            {:else}
                {#each candidates.universes as one (one.universeId)}
                    <button
                        type="button"
                        class="bkt-link"
                        data-testid="brickShareEveryone"
                        disabled={saving}
                        on:click={() => (universeId = one.universeId)}>{t.addEveryone({ universe: one.name })}</button
                    >
                {/each}
            {/if}
            {#if keyLent}
                <p class="bkt-note" data-testid="brickShareKey">{t.onLentKey()}</p>
            {/if}
            <p class="bkt-cap">{t.goesTitle()}</p>
            <p class="bkt-note">{t.goesLine()}</p>
            <p class="bkt-cap">{t.staysTitle()}</p>
            <p class="bkt-note">{t.staysLine()}</p>
            {#if holder}
                <p class="bkt-note" data-testid="brickShareApps">{t.appsAskFirst()}</p>
            {/if}
        {/if}
    </div>
    {#if saveFailed}
        <p class="bkt-note bkt-bad" role="alert">{t.saveFailed()}</p>
    {/if}
    {#if candidates}
        <button
            type="button"
            class="bkt-main"
            disabled={saving || (picked.size === 0 && !universeId)}
            data-testid="brickShareDone"
            on:click={share}>{first ? t.share() : t.add()}</button
        >
    {/if}
</div>
