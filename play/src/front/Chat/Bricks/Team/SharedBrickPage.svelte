<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import PanelHeader from "../../../Components/MapEditor/EditMode/PanelHeader.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import PageGroup from "../../../external-modules/bots/components/page/PageGroup.svelte";
    import BrickLookPicker from "../BrickLookPicker.svelte";
    import BrickPicture from "../BrickPicture.svelte";
    import { reloadAfterTeamChange } from "../MyBricksStore";
    import PeoplePage from "./PeoplePage.svelte";
    import { parseSharedSettings, type SharedBrickCard, type SharedSettings } from "./Team";
    import { teamPanel } from "./TeamView";
    import { IconFileText, IconUsers } from "@wa-icons";
    import "./team.css";

    /**
     * A Brick someone shares with the person: its chat, who is in it, and, for someone who runs it, what the team shares of
     * it (name, line, instructions, look). Nothing of its holder's is here.
     */
    export let brick: SharedBrickCard;
    export let onBack: () => void;
    export let onChat: () => void;

    let people = false;
    let looks = false;
    let settings: SharedSettings | undefined;
    /** What Orbit last answered: a field that differs from it is the person's own typing, not saved yet. */
    let kept: SharedSettings | undefined;
    let failed = false;
    let saving = false;
    let saved = false;
    let saveFailed = false;

    $: t = $LL.chat.brick.team;
    $: runs = brick.part === "runs";
    /** Something on screen that Orbit does not have yet, so the page must not say it is saved. */
    $: unsaved =
        !!settings &&
        !!kept &&
        (settings.name.trim() !== kept.name ||
            settings.description !== kept.description ||
            settings.chatInstructions !== kept.chatInstructions);

    async function load() {
        failed = false;
        try {
            settings = parseSharedSettings(await botApiService.getSharedBrick(brick.id));
            kept = settings && { ...settings };
            if (!settings) failed = true;
        } catch (error) {
            console.warn("Could not read a shared Brick", error);
            failed = true;
        }
    }

    async function save(change: Parameters<typeof botApiService.changeSharedBrick>[1]): Promise<boolean> {
        if (saving) return false;
        saving = true;
        saved = false;
        saveFailed = false;
        const sent = settings && { ...settings };
        try {
            const answer = parseSharedSettings(await botApiService.changeSharedBrick(brick.id, change));
            if (answer) take(answer, sent, change);
            saved = true;
            await reloadAfterTeamChange();
            return true;
        } catch (error) {
            console.warn("Could not change a shared Brick", error);
            saveFailed = true;
            return false;
        } finally {
            // Only one of these runs at a time: the guard above returns while it is true
            // eslint-disable-next-line require-atomic-updates
            saving = false;
        }
    }

    /** Shows what Orbit answered, leaving alone what was typed and not sent, or typed while the save was on its way. */
    function take(answer: SharedSettings, sent: SharedSettings | undefined, change: Partial<SharedSettings>) {
        const next = { ...answer };
        for (const field of ["name", "description", "chatInstructions"] as const) {
            if (!settings) break;
            const typedSince = settings[field] !== sent?.[field];
            const unsent = change[field] === undefined && settings[field] !== kept?.[field];
            if (typedSince || unsent) next[field] = settings[field];
        }
        settings = next;
        kept = { ...answer };
    }

    function saveWords() {
        if (!settings || !settings.name.trim()) return;
        // Only what was changed here: an unchanged box never writes over what a teammate saved since it was read
        const change: Partial<Pick<SharedSettings, "name" | "description" | "chatInstructions">> = {};
        if (settings.name.trim() !== kept?.name) change.name = settings.name.trim();
        if (settings.description !== kept?.description) change.description = settings.description;
        if (settings.chatInstructions !== kept?.chatInstructions) change.chatInstructions = settings.chatInstructions;
        if (Object.keys(change).length === 0) {
            saveFailed = false;
            saved = true;
            return;
        }
        save(change).catch((error) => console.error(error));
    }

    onMount(() => {
        if (brick.part === "runs") load().catch((error) => console.error(error));
    });
</script>

{#if people}
    <PeoplePage brickId={brick.id} brickName={brick.name} onBack={() => (people = false)} onLeft={onBack} />
{:else if looks && settings}
    <BrickLookPicker
        look={settings.characterTextureId ?? "brick-orange"}
        name={brick.name}
        onPick={(look) => save({ characterTextureId: look })}
        onBack={() => (looks = false)}
    />
{:else}
    <div class="bkt flex h-full min-h-0 flex-col" data-testid="sharedBrickPage">
        <PanelHeader
            title={brick.name}
            subtitle={brick.holderName
                ? runs
                    ? t.sharedByRun({ name: brick.holderName })
                    : t.sharedByUse({ name: brick.holderName })
                : undefined}
            {onBack}
            backLabel={$LL.chat.brick.backToBricks()}
            canHide={false}
        />
        <div class="bkt-scroll">
            <div class="bkt-look">
                {#if runs && settings}
                    <button
                        type="button"
                        class="bkt-lookbtn"
                        aria-label={$LL.chat.brick.pickLook()}
                        on:click={() => (looks = true)}
                    >
                        <BrickPicture look={settings.characterTextureId} size={64} />
                    </button>
                {:else}
                    <BrickPicture look={brick.characterTextureId} size={64} />
                {/if}
                {#if brick.description}
                    <p class="bkt-note">{brick.description}</p>
                {/if}
            </div>
            <button type="button" class="bkt-main" data-testid="sharedBrickChat" on:click={onChat}
                >{t.chatWith({ name: brick.name })}</button
            >
            <div data-testid="sharedBrickPeople">
                <PageGroup
                    id="people"
                    icon={IconUsers}
                    title={t.people()}
                    brief={t.peopleCount({ count: brick.people })}
                    link
                    onToggle={() => (people = true)}
                />
            </div>
            <PageGroup
                id="teamNotes"
                icon={IconFileText}
                title={t.knows()}
                brief={t.notesAll()}
                link
                onToggle={() => teamPanel.set({ id: brick.id, page: "notes" })}
            />
            {#if runs}
                {#if failed}
                    <p class="bkt-note bkt-bad">{t.loadFailed()}</p>
                    <button type="button" class="bkt-link" on:click={load}>{$LL.chat.brick.tryAgain()}</button>
                {:else if settings}
                    <label class="bkt-cap" for="bkt-name">{t.nameLabel()}</label>
                    <input id="bkt-name" class="bkt-field" maxlength="100" bind:value={settings.name} />
                    <label class="bkt-cap" for="bkt-line">{t.lineLabel()}</label>
                    <input id="bkt-line" class="bkt-field" maxlength="300" bind:value={settings.description} />
                    <label class="bkt-cap" for="bkt-inst">{t.instructionsLabel()}</label>
                    <textarea
                        id="bkt-inst"
                        class="bkt-field"
                        rows="6"
                        maxlength="4000"
                        bind:value={settings.chatInstructions}
                    />
                    {#if saveFailed}
                        <p class="bkt-note bkt-bad" role="alert">{t.saveFailed()}</p>
                    {:else if saved && !unsaved}
                        <p class="bkt-note" role="status">{t.saved()}</p>
                    {/if}
                    <button
                        type="button"
                        class="bkt-main"
                        disabled={saving || !settings.name.trim()}
                        data-testid="sharedBrickSave"
                        on:click={saveWords}>{t.save()}</button
                    >
                {/if}
            {/if}
        </div>
    </div>
{/if}

<style>
    .bkt-look {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        flex: none;
        padding: 6px 0;
        text-align: center;
    }
    .bkt-lookbtn {
        margin: 0;
        padding: 8px;
        border: 0;
        border-radius: 50%;
        background: rgba(134, 41, 252, 0.18);
        cursor: pointer;
    }
</style>
