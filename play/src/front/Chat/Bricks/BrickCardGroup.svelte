<script lang="ts">
    import { onDestroy } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import { artifactSharingChanges } from "../../Artifacts/artifactSharing";
    import { openArtifactFromLink } from "../../Artifacts/openArtifact";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import PageGroup from "../../external-modules/bots/components/page/PageGroup.svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import { CARD_TRY_MAX, CARD_WORK_MAX, parseCardChoices, toggleWork, type CardChoices } from "./BrickCardInfo";
    import { IconFileText, IconId, IconMusic, IconPhoto } from "@wa-icons";
    import "./BrickGroups.css";

    /**
     * "On its card" on a Brick's page: what people see when it visits. Its owner types a first thing to try and picks up
     * to three published pieces of its work. Nothing picked leaves the card as it was.
     */
    export let brickId: string;
    export let name: string;
    export let open = false;
    export let onToggle: (id: string) => void;

    let choices: CardChoices | undefined;
    let failed = false;
    let tryFirst = "";
    let work: string[] = [];
    let saving = false;
    let outcome: "saved" | "failed" | undefined;

    let asked = false;
    function load() {
        asked = true;
        failed = false;
        botApiService
            .getBrickCardChoices(brickId)
            .then((answer) => {
                choices = parseCardChoices(answer);
                failed = !choices;
                tryFirst = choices?.tryFirst ?? "";
                work = choices?.work ?? [];
            })
            .catch((error: unknown) => {
                console.warn("Could not read a Brick's card", error);
                failed = true;
            });
    }

    // Read when the group is first opened, not with every visit to the page. Opened again, or after something was published
    // or narrowed in the artifact's window, what can be picked is looked at again
    let wasOpen = false;
    $: opened(open);
    function opened(now: boolean) {
        if (now === wasOpen) return;
        wasOpen = now;
        if (!now) return;
        if (!asked || failed) load();
        else reread();
    }
    let sharingSeen = false;
    onDestroy(
        artifactSharingChanges.subscribe(() => {
            if (sharingSeen && choices) reread();
            sharingSeen = true;
        })
    );

    function save() {
        if (saving) return;
        saving = true;
        outcome = undefined;
        // What this page shows as Public: Orbit refuses one narrowed to link only since, so it is looked at again first
        const seenPublic = work.filter((id) => choices?.pieces.some((one) => one.id === id && one.shared === "public"));
        const sent = { tryFirst: tryFirst.trim(), work: work.join() };
        botApiService
            .saveBrickCard(brickId, { tryFirst: sent.tryFirst || null, work, seenPublic })
            // Changed again while it was on its way: what shows now is not what was saved
            .then(
                () => (outcome = tryFirst.trim() === sent.tryFirst && work.join() === sent.work ? "saved" : undefined)
            )
            .catch((error: unknown) => {
                console.warn("Could not save a Brick's card", error);
                outcome = "failed";
                if ((error as { status?: number }).status === 422) reread();
            })
            .finally(() => (saving = false));
    }

    // A piece was published, unpublished or narrowed: read what can be picked again, keeping what was typed and picked
    let rereads = 0;
    function reread() {
        const mine = ++rereads;
        botApiService
            .getBrickCardChoices(brickId)
            .then((answer) => {
                const fresh = parseCardChoices(answer);
                if (!fresh || mine !== rereads) return;
                choices = fresh;
                work = work.filter((id) => fresh.pieces.some((piece) => piece.id === id && piece.shared !== "private"));
            })
            .catch((error: unknown) => console.warn("Could not read a Brick's card", error));
    }

    function pick(id: string) {
        outcome = undefined;
        work = toggleWork(work, id);
    }

    const icon = (kind: string) => (kind === "app" ? IconMusic : kind === "svg" ? IconPhoto : IconFileText);

    $: brief =
        work.length > 0 ? $LL.chat.brick.card.briefPicked({ count: work.length }) : $LL.chat.brick.card.brief({ name });
</script>

<PageGroup id="card" icon={IconId} title={$LL.chat.brick.card.title()} {brief} {open} {onToggle}>
    <div class="bkg" data-testid="brickCard">
        {#if failed}
            <div class="bkg-retry">
                <p class="bkg-lead">{$LL.chat.brick.card.loadFailed()}</p>
                <PageButton testId="cardRetry" on:click={load}>{$LL.chat.brick.memory.retry()}</PageButton>
            </div>
        {:else if choices}
            <label class="bkg-cap" for="brick-card-try-{brickId}">{$LL.chat.brick.card.tryFirst()}</label>
            <input
                id="brick-card-try-{brickId}"
                class="bkg-field"
                dir="auto"
                maxlength={CARD_TRY_MAX}
                placeholder={$LL.chat.brick.card.tryPlaceholder()}
                bind:value={tryFirst}
                on:input={() => (outcome = undefined)}
                data-testid="cardTryFirst"
            />
            <div class="head gap">
                <span class="bkg-cap">{$LL.chat.brick.card.best()}</span>
                <span class="bkg-cn">{$LL.chat.brick.card.count({ count: work.length })}</span>
            </div>
            {#each choices.pieces as piece (piece.id)}
                <div class="bkg-tap" data-testid="cardPiece">
                    <span class="bkg-ico"><svelte:component this={icon(piece.kind)} font-size="20" /></span>
                    <span class="bkg-mtx"
                        ><span class="bkg-t" dir="auto">{piece.title}</span><span class="bkg-cn"
                            >{piece.shared === "public"
                                ? $LL.chat.brick.card.published()
                                : piece.shared === "link"
                                ? $LL.chat.brick.card.byLink()
                                : $LL.chat.brick.card.private()}</span
                        >
                        {#if piece.shared === "link" && work.includes(piece.id)}
                            <span class="bkg-cn warn" data-testid="cardLinkWarning"
                                >{$LL.chat.brick.card.linkWarning({ name })}</span
                            >
                        {/if}</span
                    >
                    {#if piece.shared === "private"}
                        <!-- Publishing is done in its own window: it opens there -->
                        <PageButton
                            testId="cardPublishFirst"
                            on:click={() => openArtifactFromLink(piece.id, piece.title)}
                            >{$LL.chat.brick.card.publishFirst()}</PageButton
                        >
                    {:else}
                        <input
                            type="checkbox"
                            class="tick"
                            checked={work.includes(piece.id)}
                            disabled={!work.includes(piece.id) && work.length >= CARD_WORK_MAX}
                            aria-label={piece.title}
                            on:change={() => pick(piece.id)}
                            data-testid="cardPick"
                        />
                    {/if}
                </div>
            {:else}
                <p class="bkg-note">{$LL.chat.brick.card.none({ name })}</p>
            {/each}
            <div class="bkg-off">
                <PageButton tall go disabled={saving} testId="cardSave" on:click={save}
                    >{$LL.chat.brick.card.save()}</PageButton
                >
                {#if outcome}
                    <p class="bkg-note" role="status">
                        {outcome === "saved" ? $LL.chat.brick.card.saved() : $LL.chat.brick.card.saveFailed()}
                    </p>
                {/if}
            </div>
        {/if}
    </div>
</PageGroup>

<style>
    .head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
    }
    .head.gap {
        margin-top: 10px;
    }
    .warn {
        color: #fcd34d;
    }
    .tick {
        flex: none;
        width: 22px;
        height: 22px;
        margin: 0 4px;
        border: 2px solid rgba(244, 242, 250, 0.4);
        border-radius: 6px;
        background-color: transparent;
        cursor: pointer;
        accent-color: #7c3aed;
    }
    .tick:checked {
        border-color: #7c3aed;
        background-color: #7c3aed;
    }
    .tick:disabled {
        cursor: default;
        opacity: 0.4;
    }
</style>
