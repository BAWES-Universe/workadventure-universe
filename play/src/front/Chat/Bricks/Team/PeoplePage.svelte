<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import PanelHeader from "../../../Components/MapEditor/EditMode/PanelHeader.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { canOpenOrbit, openOrbitPage } from "../../../external-modules/admin-api/index";
    import { reloadAfterTeamChange } from "../MyBricksStore";
    import AddPeoplePage from "./AddPeoplePage.svelte";
    import ConfirmCard from "./ConfirmCard.svelte";
    import MyKeyChoice from "./MyKeyChoice.svelte";
    import PersonLine from "./PersonLine.svelte";
    import { parsePeople, refusalCode, type BrickPeople, type BrickPerson } from "./Team";
    import "./team.css";

    /**
     * Who is in a Brick (mock 22 Dec, "People"): each person and their part. Someone who runs it taps a person to change
     * their part or remove them, and adds more; anyone in it can leave. Each of those asks first. A Brick that only its
     * holder is in opens straight on Share.
     */
    export let brickId: string;
    export let brickName: string;
    export let onBack: () => void;
    /** The person left: the Brick is not theirs to look at any more. */
    export let onLeft: () => void;

    type Ask =
        | { kind: "person"; person: BrickPerson }
        | { kind: "remove"; person: BrickPerson }
        | { kind: "universe"; universeId: string; name: string }
        | { kind: "leave" }
        | { kind: "myKey"; keyId: string | null };

    let view: BrickPeople | undefined;
    let failed = false;
    let adding = false;
    let ask: Ask | undefined;
    let busy = false;
    let refused: "has_computer" | "changed" | "taken_off" | "other" | undefined;
    let successor: string | undefined;

    $: t = $LL.chat.brick.team;
    $: runs = view?.you === "holder" || view?.you === "runs";
    $: holder = view?.you === "holder";
    $: others = (view?.people ?? []).filter((person) => !person.you && !person.invited);
    $: alone = !!view && view.people.length === 1 && view.teams.length === 0;
    // Who keeps running it once the person has gone, to say so before they do: the one Orbit would pick, and is told
    $: keeper = others.find((person) => person.part === "runs");
    // Someone who only uses it, asked to take it over and not yet answered
    $: waiting = holder ? others.find((person) => person.askedToHold) : undefined;
    $: picked = others.find((person) => person.uuid === successor);

    async function load() {
        failed = false;
        try {
            view = parsePeople(await botApiService.getBrickPeople(brickId));
            if (!view) failed = true;
            // Sharing a Brick that nobody else is in yet starts on the adding
            else if (view.you === "holder" && view.people.length === 1 && view.teams.length === 0) adding = true;
        } catch (error) {
            console.warn("Could not read who is in a Brick", error);
            failed = true;
        }
    }

    function open(next: Ask | undefined) {
        ask = next;
        refused = undefined;
        successor = undefined;
    }

    async function change(run: () => Promise<unknown>, left = false) {
        if (busy) return;
        busy = true;
        refused = undefined;
        try {
            const answer = await run();
            await reloadAfterTeamChange();
            if (left) onLeft();
            else {
                view = parsePeople(answer) ?? view;
                open(undefined);
            }
        } catch (error) {
            console.warn("Could not change who is in a Brick", error);
            // A key that is not theirs any more, or a Brick that now takes none, is a change like any other
            const said = refusalCode(error);
            const code = said === "unknown_key" || said === "fixed_provider" ? "changed" : said;
            refused = code === "has_computer" || code === "changed" || code === "taken_off" ? code : "other";
            // What the card said is no longer so: show what is
            if (code === "changed") {
                ask = undefined;
                await load();
            }
        } finally {
            // Only one of these runs at a time: the guard above returns while it is true
            // eslint-disable-next-line require-atomic-updates
            busy = false;
        }
    }

    function leaveNow() {
        const handTo = holder ? keeper?.uuid : undefined;
        // A holder's yes was to "theirs at once": Orbit refuses it when they would now have to be asked
        const ask = holder ? { ask: false } : {};
        return change(() => botApiService.leaveBrick(brickId, { holder, ...(handTo ? { handTo } : {}), ...ask }), true);
    }

    /** Nobody else runs it: the one picked only uses it, so they are asked and the holder stays until they say yes. */
    function askToTakeOver() {
        const handTo = successor;
        if (!handTo) return;
        return change(async () => {
            await botApiService.leaveBrick(brickId, { holder: true, handTo, ask: true });
            await load();
        });
    }

    function partLine(person: BrickPerson): string {
        const runsIt = person.holder || person.part === "runs";
        if (person.invited) return runsIt ? t.invitedRuns() : t.invitedUses();
        if (person.you) return runsIt ? t.youRunIt() : t.youUseIt();
        return runsIt ? t.runsIt() : t.usesIt();
    }

    onMount(() => {
        load().catch((error) => console.error(error));
    });
</script>

{#if adding}
    <AddPeoplePage
        {brickId}
        {brickName}
        first={alone}
        keyLent={view?.keyLent === true}
        {holder}
        onBack={() => (alone ? onBack() : (adding = false))}
        onDone={(people) => {
            view = people ?? view;
            adding = false;
            reloadAfterTeamChange().catch((error) => console.error(error));
        }}
    />
{:else}
    <div class="bkt flex h-full min-h-0 flex-col" data-testid="brickPeople">
        <PanelHeader
            title={t.people()}
            subtitle={brickName}
            {onBack}
            backLabel={$LL.chat.brick.backToBricks()}
            canHide={false}
        />
        <div class="bkt-scroll">
            {#if failed}
                <p class="bkt-note bkt-bad">{t.loadFailed()}</p>
                <button type="button" class="bkt-link" on:click={load}>{$LL.chat.brick.tryAgain()}</button>
            {:else if !view}
                <p class="bkt-note">{$LL.chat.brick.loading()}</p>
            {:else}
                {#each view.people as person (person.uuid)}
                    <PersonLine name={person.name} textures={person.textures} line={partLine(person)}>
                        {#if runs && !person.you && !person.holder}
                            <button
                                type="button"
                                class="bkt-pill"
                                data-testid="brickPersonChange"
                                disabled={busy}
                                aria-label={t.changeFor({ name: person.name })}
                                on:click={() => open({ kind: "person", person })}>{t.change()}</button
                            >
                        {/if}
                    </PersonLine>
                {/each}
                {#each view.teams as team (team.universeId)}
                    <PersonLine name={t.everyoneOf({ universe: team.name })} line={t.everyoneLine()}>
                        {#if runs}
                            <button
                                type="button"
                                class="bkt-pill"
                                data-testid="brickTeamStop"
                                disabled={busy}
                                on:click={() =>
                                    open({ kind: "universe", universeId: team.universeId, name: team.name })}
                                >{t.stopSharing()}</button
                            >
                        {/if}
                    </PersonLine>
                {/each}

                {#if view.myKey && !ask}
                    <MyKeyChoice
                        myKey={view.myKey}
                        {brickName}
                        holderName={view.people.find((person) => person.holder)?.name}
                        keyLent={view.keyLent}
                        {busy}
                        canAddKey={canOpenOrbit()}
                        onPick={(keyId) => open({ kind: "myKey", keyId })}
                        onAddKey={() => openOrbitPage("/admin/you/ai-keys")}
                    />
                {/if}

                {#if waiting && !ask}
                    <p class="bkt-note" data-testid="brickHandOverWaiting">{t.waitingFor({ name: waiting.name })}</p>
                    <button
                        type="button"
                        class="bkt-link"
                        data-testid="brickKeep"
                        disabled={busy}
                        on:click={() =>
                            change(async () => {
                                await botApiService.keepBrick(brickId);
                                await load();
                            })}>{t.keepIt()}</button
                    >
                {/if}
                {#if ask?.kind === "person"}
                    {@const person = ask.person}
                    <ConfirmCard
                        eyebrow={brickName}
                        title={person.part === "runs"
                            ? t.makeUses({ name: person.name })
                            : t.makeRuns({ name: person.name })}
                        yes={t.yesChange()}
                        no={t.keep()}
                        {busy}
                        testId="brickPartAsk"
                        onYes={() =>
                            change(() =>
                                botApiService.changeBrickPart(
                                    brickId,
                                    person.uuid,
                                    person.part === "runs" ? "uses" : "runs"
                                )
                            )}
                        onNo={() => open(undefined)}
                    >
                        <p>{person.part === "runs" ? t.makeUsesLine() : t.makeRunsLine()}</p>
                        <button
                            type="button"
                            class="bkt-link bad"
                            disabled={busy}
                            on:click={() => open({ kind: "remove", person })}
                            >{t.removeName({ name: person.name })}</button
                        >
                    </ConfirmCard>
                {:else if ask?.kind === "remove"}
                    {@const person = ask.person}
                    <ConfirmCard
                        eyebrow={brickName}
                        title={t.removeAsk({ name: person.name })}
                        yes={t.remove()}
                        no={t.keep()}
                        danger
                        {busy}
                        testId="brickRemoveAsk"
                        onYes={() => change(() => botApiService.removeBrickPerson(brickId, person.uuid))}
                        onNo={() => open(undefined)}
                    >
                        <p>{t.removeLine({ name: person.name })}</p>
                    </ConfirmCard>
                {:else if ask?.kind === "universe"}
                    {@const universeId = ask.universeId}
                    <ConfirmCard
                        eyebrow={brickName}
                        title={t.stopAsk({ universe: ask.name })}
                        yes={t.stopSharing()}
                        no={t.keep()}
                        danger
                        {busy}
                        testId="brickTeamAsk"
                        onYes={() => change(() => botApiService.removeBrickUniverse(brickId, universeId))}
                        onNo={() => open(undefined)}
                    >
                        <p>{t.stopLine()}</p>
                    </ConfirmCard>
                {:else if ask?.kind === "myKey" && view.myKey}
                    {@const keyId = ask.keyId}
                    {@const key = view.myKey.options.find((option) => option.id === keyId)}
                    <!-- Whose key pays changes only on a yes, as when it is asked for by talking -->
                    <ConfirmCard
                        eyebrow={brickName}
                        title={keyId === null
                            ? t.stopKeyAsk({ brick: brickName })
                            : t.useKeyAsk({ name: key?.name ?? "", brick: brickName })}
                        yes={keyId === null ? t.stopKeyYes() : t.useKeyYes()}
                        no={keyId === null ? t.keep() : t.notNow()}
                        {busy}
                        testId="brickMyKeyAsk"
                        onYes={() => change(() => botApiService.setMyBrickKey(brickId, keyId))}
                        onNo={() => open(undefined)}
                    >
                        {#if keyId !== null}
                            <p>{t.yourKeyLine({ brick: brickName })}</p>
                        {/if}
                    </ConfirmCard>
                {:else if ask?.kind === "leave"}
                    {#if holder && !keeper && others.length === 0}
                        <p class="bkt-note" data-testid="brickLeaveNobody">{t.nobodyNext()}</p>
                        <button
                            type="button"
                            class="bkt-link"
                            data-testid="brickLeaveStay"
                            on:click={() => open(undefined)}>{t.stay()}</button
                        >
                    {:else}
                        <ConfirmCard
                            eyebrow={holder && keeper ? t.keepsRunning({ name: keeper.name }) : brickName}
                            title={t.leaveAsk({ name: brickName })}
                            yes={holder && !keeper && picked ? t.askName({ name: picked.name }) : t.leave()}
                            no={t.stay()}
                            danger
                            {busy}
                            yesDisabled={holder && !keeper && !successor}
                            testId="brickLeaveAsk"
                            onYes={() => (holder && !keeper ? askToTakeOver() : leaveNow())}
                            onNo={() => open(undefined)}
                        >
                            <p>{holder ? t.leaveHolderLine() : t.leaveLine()}</p>
                            {#if holder && !keeper}
                                <p>{t.askedFirst()}</p>
                                <p>{t.pickNext()}</p>
                                {#each others as person (person.uuid)}
                                    <button
                                        type="button"
                                        class="bkt-pill"
                                        aria-pressed={successor === person.uuid}
                                        data-testid="brickLeaveNext"
                                        disabled={busy}
                                        on:click={() => (successor = person.uuid)}
                                        >{successor === person.uuid ? "✓ " : ""}{person.name}</button
                                    >
                                {/each}
                            {/if}
                        </ConfirmCard>
                    {/if}
                {/if}
                {#if refused}
                    <p class="bkt-note bkt-bad" role="alert">
                        {refused === "has_computer"
                            ? t.hasComputer()
                            : refused === "changed"
                            ? t.changedSince()
                            : refused === "taken_off"
                            ? t.takenOff()
                            : t.saveFailed()}
                    </p>
                {/if}

                {#if runs}
                    <button
                        type="button"
                        class="bkt-link"
                        data-testid="brickAddPeople"
                        disabled={busy}
                        on:click={() => (adding = true)}>{t.addPeople()}</button
                    >
                {/if}
                {#if !alone}
                    <button
                        type="button"
                        class="bkt-link bad"
                        data-testid="brickLeave"
                        disabled={busy}
                        on:click={() => open({ kind: "leave" })}>{t.leaveBrick()}</button
                    >
                {/if}
            {/if}
        </div>
    </div>
{/if}
