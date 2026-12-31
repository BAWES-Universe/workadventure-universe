<script lang="ts">
    import { onMount } from "svelte";
    import { readable, type Readable } from "svelte/store";
    import LL from "../../../../i18n/i18n-svelte";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { myBricksStore } from "../MyBricksStore";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { readSkillDetail, type SkillOffer } from "./BrickSkill";
    import { brickSkills, changeSkills, loadSkills } from "./BrickSkillStore";
    import { problemWords } from "./SkillWords";

    /** The Brick offers to remember the steps of a job (approved item 21): nothing is saved until its owner presses Save skill. */
    export let offer: SkillOffer;
    export let messageId: string;
    /** The message was deleted: the card goes with it. */
    export let deleted: Readable<boolean> = readable(false);

    const NO_KEY = "brickSkillNo";

    let busy = false;
    let changing = false;
    let title = offer.title;
    let steps = offer.steps;
    let turnedDown = wasTurnedDown();

    function turnedDownList(): string[] {
        try {
            const list: unknown = JSON.parse(localStorage.getItem(NO_KEY) ?? "[]");
            return Array.isArray(list) ? list.filter((one): one is string => typeof one === "string") : [];
        } catch {
            return [];
        }
    }

    function wasTurnedDown() {
        return turnedDownList().includes(messageId);
    }

    function no() {
        turnedDown = true;
        try {
            localStorage.setItem(NO_KEY, JSON.stringify([...turnedDownList(), messageId].slice(-200)));
        } catch {
            // Kept for this visit only
        }
    }

    onMount(() => {
        void loadSkills(offer.botId);
    });

    $: stored = $brickSkills.get(offer.botId);
    $: same =
        stored && stored !== "failed"
            ? stored.skills.find((skill) => skill.source === "taught" && skill.title === title.trim())
            : undefined;
    $: if (same && same.id !== asked) void readKept(same.id);
    // Kept now: the card says so instead of offering it again. Read from the skill as it stands, so one replaced or removed since
    // is offered again, and the same title with other steps is a new offer
    $: already = !!same && kept?.id === same.id && kept.file.endsWith(`\n# ${title.trim()}\n\n${steps.trim()}\n`);
    /** Until the saved steps are read, the card neither offers nor says saved */
    $: unsure = !!same && kept?.id !== same.id;
    $: name = ($myBricksStore ?? []).find((brick) => brick.id === offer.botId)?.name ?? "Brick";

    let asked: string | undefined;
    let kept: { id: string; file: string } | undefined;

    async function readKept(id: string) {
        asked = id;
        let file = "";
        try {
            const detail = readSkillDetail(await botApiService.brickSkill(offer.botId, id));
            file = detail?.files.find((one) => one.path === "SKILL.md")?.text ?? "";
        } catch (error) {
            // Offered again: saving it takes the old one's place
            console.warn("Could not read a saved skill", error);
        }
        if (asked === id) kept = { id, file };
    }

    async function save() {
        if (busy || !title.trim() || !steps.trim()) return;
        busy = true;
        const why = await changeSkills(offer.botId, { action: "teach", title: title.trim(), steps: steps.trim() });
        // eslint-disable-next-line require-atomic-updates
        busy = false;
        if (why) {
            warningMessageStore.addWarningMessage(problemWords($LL, why));
            return;
        }
        changing = false;
    }
</script>

{#if !$deleted && !turnedDown && stored && stored !== "failed"}
    <div class="bso" data-testid="brickSkillOffer">
        {#if changing && !already}
            <input
                class="bso-field"
                bind:value={title}
                disabled={busy}
                maxlength="80"
                aria-label={$LL.chat.brick.skills.nameField()}
                data-testid="skillOfferTitle"
            />
            <textarea
                class="bso-field"
                bind:value={steps}
                disabled={busy}
                rows="5"
                maxlength="4000"
                aria-label={$LL.chat.brick.skills.stepsField()}
                data-testid="skillOfferSteps"
            />
        {:else}
            <p class="bso-t">{title}</p>
            <p class="bso-steps">{steps}</p>
        {/if}
        {#if already}
            <p class="bso-saved" role="status" data-testid="skillOfferSaved">
                {$LL.chat.brick.skills.savedTo({ name })}
            </p>
        {:else if !unsure}
            <div class="bso-acts">
                <button
                    type="button"
                    class="bso-go"
                    disabled={busy || !title.trim() || !steps.trim()}
                    data-testid="skillOfferSave"
                    on:click={save}>{$LL.chat.brick.skills.save()}</button
                >
                {#if !changing}
                    <button
                        type="button"
                        class="bso-btn"
                        disabled={busy}
                        data-testid="skillOfferChange"
                        on:click={() => (changing = true)}>{$LL.chat.brick.skills.change()}</button
                    >
                {/if}
                <button type="button" class="bso-btn" disabled={busy} data-testid="skillOfferNo" on:click={no}
                    >{$LL.chat.brick.skills.no()}</button
                >
            </div>
        {/if}
    </div>
{/if}

<style>
    .bso {
        display: flex;
        flex-direction: column;
        gap: 8px;
        box-sizing: border-box;
        max-width: 360px;
        margin-block: 0 8px;
        margin-inline: 52px 16px;
        padding: 14px;
        border: 1px solid rgba(167, 139, 250, 0.26);
        border-radius: 18px;
        background: #211d30;
        color: #fff;
        text-align: start;
    }
    p {
        margin: 0;
    }
    .bso-t {
        font-size: 16px;
        font-weight: 700;
        overflow-wrap: anywhere;
    }
    .bso-steps {
        font-size: 13.5px;
        line-height: 1.6;
        white-space: pre-line;
        overflow-wrap: anywhere;
        color: rgba(244, 242, 250, 0.64);
    }
    .bso-field {
        box-sizing: border-box;
        width: 100%;
        margin: 0;
        padding: 8px 10px;
        border: 1px solid rgba(167, 139, 250, 0.4);
        border-radius: 12px;
        background: rgba(0, 0, 0, 0.24);
        font: inherit;
        font-size: 14px;
        line-height: 1.5;
        color: #fff;
        resize: vertical;
    }
    .bso-acts {
        display: flex;
        gap: 8px;
        margin-top: 4px;
    }
    .bso-go,
    .bso-btn {
        height: 36px;
        margin: 0;
        padding: 0 16px;
        border-radius: 999px;
        font: inherit;
        font-size: 13.5px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .bso-go {
        flex: 1;
        border: 0;
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .bso-go:disabled,
    .bso-btn:disabled {
        opacity: 0.5;
        cursor: default;
    }
    .bso-btn {
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: rgba(255, 255, 255, 0.06);
    }
    .bso-saved {
        font-size: 13px;
        font-weight: 600;
        color: #86efac;
    }
</style>
