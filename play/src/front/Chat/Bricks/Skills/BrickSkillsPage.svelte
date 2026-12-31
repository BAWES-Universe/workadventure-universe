<script lang="ts">
    import { onDestroy, onMount, type ComponentType } from "svelte";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import PanelHeader from "../../../Components/MapEditor/EditMode/PanelHeader.svelte";
    import PageSwitch from "../../../external-modules/bots/components/page/PageSwitch.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { composerSeedStore } from "../../Stores/ComposerSeedStore";
    import { shortDay } from "../Brick";
    import { openBrickChat } from "../BrickChat";
    import {
        readSkillDetail,
        skillLook,
        type Skill,
        type SkillDetail,
        type SkillLook,
        type SkillProblem,
    } from "./BrickSkill";
    import { brickSkills, changeSkills, loadSkills, lookAtSkill, type SkillSending } from "./BrickSkillStore";
    import { problemWords } from "./SkillWords";
    import SkillRow from "./SkillRow.svelte";
    import {
        IconBrandInstagram,
        IconBulb,
        IconChevronRight,
        IconCircleCheck,
        IconCode,
        IconFileTypePdf,
        IconFileZip,
        IconLink,
        IconMessageCircle,
        IconPlus,
        IconPresentation,
        IconReceipt,
        IconRefresh,
        IconShieldLock,
        IconSparkles,
    } from "@wa-icons";

    /**
     * The Skills of one Brick (approved item 21): each one on or off; "Add a skill" (paste a link, upload a file, teach it in chat,
     * or take one from Universe); and what a new one does, checked before it is added.
     */
    export let botId: string;
    export let name: string;
    export let onBack: () => void;

    /** While a skill is being read, its screen asks again this often. */
    const LOOK_AGAIN_MS = 2_000;
    /** A ZIP past this is more than a skill can be; Orbit refuses it too. */
    const MAX_UPLOAD_BYTES = 1_000_000;

    type View =
        | { at: "list" }
        | { at: "add" }
        | { at: "universe" }
        | { at: "draft"; id: string }
        | { at: "skill"; id: string }
        | { at: "files"; from: View & { at: "draft" | "skill" } };

    let view: View = { at: "list" };
    let detail: SkillDetail | undefined;
    let link = "";
    let problem: SkillProblem | "failed" | undefined;
    let busy = false;
    /** The draft being added: Cancel and Back wait for it, as it can no longer be thrown away */
    let adding: string | undefined;
    let removing = false;
    let picker: HTMLInputElement;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;

    const ICONS: Record<SkillLook, ComponentType> = {
        receipt: IconReceipt,
        pdf: IconFileTypePdf,
        slides: IconPresentation,
        posts: IconBrandInstagram,
        other: IconBulb,
    };

    $: text = $LL.chat.brick.skills;
    $: stored = $brickSkills.get(botId);
    $: skills = stored && stored !== "failed" ? stored : undefined;
    $: title =
        view.at === "list"
            ? text.title()
            : view.at === "add"
            ? text.add()
            : view.at === "universe"
            ? text.universe()
            : detail?.title ?? text.add();

    onMount(() => {
        void loadSkills(botId);
    });
    onDestroy(() => {
        gone = true;
        clearTimeout(timer);
    });

    function show(next: View) {
        clearTimeout(timer);
        problem = undefined;
        removing = false;
        if (next.at !== "files") detail = next.at === "draft" || next.at === "skill" ? undefined : detail;
        view = next;
    }

    function back() {
        if (view.at === "list") return onBack();
        if (view.at === "add") return show({ at: "list" });
        if (view.at === "universe") return show({ at: "add" });
        if (view.at === "files") {
            view = view.from;
            // An answer that came while the files were open was dropped, and the asking stopped with it
            if (view.at === "draft") void read(view.id);
            return;
        }
        if (view.at === "draft") {
            cancel(view.id);
            return;
        }
        show({ at: "list" });
    }

    /** Reads one skill or draft, and again while it is being checked. */
    async function read(id: string) {
        clearTimeout(timer);
        let found: SkillDetail | undefined;
        try {
            found = readSkillDetail(await botApiService.brickSkill(botId, id));
        } catch (error) {
            console.warn("Could not read a skill", error);
        }
        // The person went elsewhere while this was on its way
        if (gone || !((view.at === "draft" || view.at === "skill") && view.id === id)) return;
        if (found) detail = found;
        else if (!detail) problem = "failed";
        if (view.at === "draft" && (!detail || detail.status === "checking")) {
            // eslint-disable-next-line require-atomic-updates
            timer = setTimeout(() => void read(id), LOOK_AGAIN_MS);
        }
    }

    function open(id: string, at: "draft" | "skill") {
        show({ at, id });
        void read(id);
    }

    async function send(what: SkillSending) {
        if (busy) return;
        busy = true;
        problem = undefined;
        const answer = await lookAtSkill(botId, what);
        // eslint-disable-next-line require-atomic-updates
        busy = false;
        if (gone || view.at !== "add") return;
        if ("problem" in answer) problem = answer.problem;
        else open(answer.id, "draft");
    }

    function look() {
        const value = link.trim();
        if (value) void send({ action: "look", link: value });
    }

    function readAs(file: File, how: "text" | "url"): Promise<string> {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
            reader.onerror = () => reject(new Error("Could not read the file"));
            if (how === "text") reader.readAsText(file);
            else reader.readAsDataURL(file);
        });
    }

    async function upload() {
        const file = picker.files?.[0];
        picker.value = "";
        if (!file) return;
        if (file.size > MAX_UPLOAD_BYTES) {
            problem = "too_big";
            return;
        }
        try {
            if (/\.zip$/i.test(file.name)) {
                const url = await readAs(file, "url");
                await send({ action: "zip", data: url.slice(url.indexOf(",") + 1) });
            } else if (/\.md$/i.test(file.name)) {
                await send({ action: "file", text: await readAs(file, "text") });
            } else {
                problem = "bad_file";
            }
        } catch (error) {
            console.warn(error);
            problem = "bad_file";
        }
    }

    async function teach() {
        const start = $LL.chat.brick.skills.teachStart();
        try {
            const room = await openBrickChat(botId);
            if (room) composerSeedStore.set({ roomId: room.id, text: start });
        } catch (error) {
            console.warn("Could not open the Brick's chat", error);
            warningMessageStore.addWarningMessage($LL.chat.brick.skills.failed());
        }
    }

    async function change(what: Parameters<typeof changeSkills>[1]): Promise<boolean> {
        if (busy) return false;
        busy = true;
        const why = await changeSkills(botId, what);
        // eslint-disable-next-line require-atomic-updates
        busy = false;
        if (why) warningMessageStore.addWarningMessage(problemWords($LL, why));
        return !why;
    }

    const isDraft = (id: string) => view.at === "draft" && view.id === id;

    function cancel(id: string) {
        // A second tap can already be queued before the disabled button is painted.
        if (id === adding || !isDraft(id)) return;
        void changeSkills(botId, { action: "cancel", id });
        show({ at: "add" });
    }

    async function add(id: string) {
        if (busy || !isDraft(id)) return;
        adding = id;
        const added = await change({ action: "add", id });
        adding = undefined;
        if (gone) return;
        // Only from that draft, or the files read from it: a refusal stays there, to be pressed again
        const shown = view.at === "files" ? view.from : view;
        if (added && shown.at === "draft" && shown.id === id) show({ at: "list" });
    }

    async function remove(id: string) {
        if (await change({ action: "remove", id })) show({ at: "list" });
    }

    const sourceLine = (skill: Pick<Skill, "source" | "addedAt">) =>
        skill.source === "taught"
            ? $LL.chat.brick.skills.taught({ day: shortDay(Date.parse(skill.addedAt), $locale) })
            : skill.source === "universe"
            ? $LL.chat.brick.skills.fromUniverse()
            : skill.source === "link"
            ? $LL.chat.brick.skills.fromLink()
            : $LL.chat.brick.skills.fromFile();

    const inLanguage = (words: { en: string; ar: string }) =>
        $locale.startsWith("ar") && words.ar ? words.ar : words.en;
</script>

<div class="sk flex h-full min-h-0 flex-col" data-testid="brickSkillsPage">
    <PanelHeader
        {title}
        onBack={back}
        backLabel={view.at === "list" ? name : $LL.chat.brick.skills.title()}
        canHide={false}
    />

    <div class="sk-body">
        {#if view.at === "list"}
            <p class="sk-lead">{text.lead({ name })}</p>
            {#if stored === "failed"}
                <p class="sk-lead">{text.loadFailed()}</p>
                <button type="button" class="sk-pill" on:click={() => loadSkills(botId)}>{text.retry()}</button>
            {:else if !skills}
                <p class="sk-lead">{$LL.chat.brick.loading()}</p>
            {:else}
                <div>
                    {#each skills.skills as skill (skill.id)}
                        <SkillRow
                            icon={ICONS[skillLook(skill.title)]}
                            title={skill.title}
                            line={sourceLine(skill)}
                            onOpen={() => open(skill.id, "skill")}
                            testId="skillRow"
                        >
                            <PageSwitch
                                checked={skill.on}
                                label={skill.title}
                                disabled={busy}
                                testId="skillOn"
                                onChange={(on) => void change({ action: "on", id: skill.id, on })}
                            />
                        </SkillRow>
                    {/each}
                </div>
            {/if}
        {:else if view.at === "add"}
            <p class="sk-lead">{text.addLead()} {text.usesAi({ name })}</p>
            <form class="sk-link" on:submit|preventDefault={look}>
                <IconLink font-size="19" />
                <input
                    type="text"
                    bind:value={link}
                    placeholder={text.linkPlaceholder()}
                    aria-label={text.linkPlaceholder()}
                    autocapitalize="off"
                    autocorrect="off"
                    spellcheck="false"
                    dir="ltr"
                    maxlength="500"
                    data-testid="skillLink"
                />
                <button type="submit" class="sk-go" disabled={busy || !link.trim()} data-testid="skillLook"
                    >{text.look()}</button
                >
            </form>
            {#if problem}
                <p class="sk-bad" role="alert" data-testid="skillProblem">{problemWords($LL, problem)}</p>
            {/if}
            <button
                type="button"
                class="sk-way"
                disabled={busy}
                data-testid="skillUpload"
                on:click={() => picker.click()}
            >
                <span class="sk-disc"><IconFileZip font-size="21" /></span>
                <span class="sk-tx"
                    ><span class="sk-t">{text.upload()}</span><span class="sk-u">{text.uploadLine()}</span></span
                >
                <span class="sk-chev"><IconChevronRight font-size="18" /></span>
            </button>
            <input bind:this={picker} type="file" accept=".zip,.md" hidden on:change={upload} data-testid="skillFile" />
            <button type="button" class="sk-way" data-testid="skillTeach" on:click={teach}>
                <span class="sk-disc"><IconMessageCircle font-size="21" /></span>
                <span class="sk-tx"
                    ><span class="sk-t">{text.teach()}</span><span class="sk-u">{text.teachLine({ name })}</span></span
                >
                <span class="sk-chev"><IconChevronRight font-size="18" /></span>
            </button>
            <button type="button" class="sk-way" data-testid="skillUniverse" on:click={() => show({ at: "universe" })}>
                <span class="sk-disc"><IconSparkles font-size="21" /></span>
                <span class="sk-tx"
                    ><span class="sk-t">{text.universe()}</span><span class="sk-u">{text.universeLine()}</span></span
                >
                <span class="sk-chev"><IconChevronRight font-size="18" /></span>
            </button>
        {:else if view.at === "universe"}
            <div>
                {#each skills?.universe ?? [] as choice (choice.name)}
                    <SkillRow
                        icon={IconSparkles}
                        title={inLanguage(choice.title)}
                        line={inLanguage(choice.about)}
                        testId="universeSkill"
                    >
                        <button
                            type="button"
                            class="sk-pill"
                            disabled={busy || choice.added}
                            on:click={() =>
                                change({
                                    action: "universe",
                                    name: choice.name,
                                    language: $locale.startsWith("ar") ? "ar" : "en",
                                })}>{choice.added ? text.added() : text.addOne()}</button
                        >
                    </SkillRow>
                {/each}
            </div>
        {:else if view.at === "files"}
            {#each detail?.files ?? [] as file (file.path)}
                <p class="sk-path" dir="ltr">{file.path}</p>
                <pre class="sk-file" dir="ltr">{file.text}</pre>
            {/each}
        {:else if !detail}
            <p class="sk-lead" role="status">{problem ? text.failed() : text.reading()}</p>
        {:else}
            <p class="sk-from">
                {detail.origin ? text.from({ origin: detail.origin }) : sourceLine(detail)}
            </p>
            <p class="sk-about">{detail.description}</p>
            {#if detail.status === "checking"}
                <p class="sk-wait" role="status" data-testid="skillReading">
                    {detail.waiting === "usage"
                        ? text.waitingUsage()
                        : detail.waiting === "ai"
                        ? text.waitingAi({ name })
                        : text.reading()}
                </p>
            {:else if detail.status === "refused"}
                <p class="sk-bad" role="alert" data-testid="skillRefused">
                    {text.refused()}
                    {detail.reason && detail.reason !== "check_failed" ? detail.reason : text.checkFailed()}
                </p>
            {:else}
                <div class="sk-card" data-testid="skillChecked">
                    <SkillRow icon={IconCircleCheck} tone="good" title={text.clean()} line={text.cleanLine()} />
                    {#if detail.programs > 0}
                        <SkillRow
                            icon={IconCode}
                            tone="care"
                            title={text.programs({ count: detail.programs })}
                            line={text.programsLine({ name })}
                        />
                    {/if}
                    <SkillRow icon={IconShieldLock} title={text.access()} line={text.accessLine()} />
                    {#if detail.replaces}
                        <SkillRow
                            icon={IconRefresh}
                            tone="care"
                            title={text.replaces({ title: detail.replaces })}
                            line={text.replacesLine({ name })}
                        />
                    {/if}
                </div>
            {/if}
            {#if detail.files.length > 0}
                <button
                    type="button"
                    class="sk-read"
                    data-testid="skillReadFiles"
                    on:click={() => {
                        if (view.at === "draft" || view.at === "skill") view = { at: "files", from: view };
                    }}>{text.readFiles({ count: detail.files.length })}</button
                >
            {/if}
        {/if}
    </div>

    {#if view.at === "list" && skills}
        <div class="sk-foot">
            <button type="button" class="sk-cta" data-testid="skillAdd" on:click={() => show({ at: "add" })}>
                <IconPlus font-size="20" />{text.add()}
            </button>
        </div>
    {:else if view.at === "draft"}
        {@const id = view.id}
        <div class="sk-foot">
            <button
                type="button"
                class="sk-cancel"
                disabled={adding === id}
                data-testid="skillCancel"
                on:click={() => cancel(id)}>{text.cancel()}</button
            >
            {#if detail?.status === "checked"}
                <button type="button" class="sk-cta" disabled={busy} data-testid="skillAddTo" on:click={() => add(id)}
                    >{adding === id ? text.adding() : text.addTo({ name })}</button
                >
            {/if}
        </div>
    {:else if view.at === "skill" && detail}
        {@const id = view.id}
        <div class="sk-foot">
            {#if removing}
                <button type="button" class="sk-cancel" on:click={() => (removing = false)}>{text.cancel()}</button>
            {/if}
            <button
                type="button"
                class="sk-cancel sk-remove"
                disabled={busy}
                data-testid="skillRemove"
                on:click={() => (removing ? remove(id) : (removing = true))}
                >{removing ? text.removeSure() : text.remove()}</button
            >
        </div>
    {/if}
</div>

<style>
    .sk {
        box-sizing: border-box;
        gap: 10px;
        padding: 12px 14px 14px;
        color: #fff;
    }
    .sk-body {
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-height: 0;
        flex: 1;
        overflow-y: auto;
        scrollbar-width: none;
    }
    p {
        margin: 0;
    }
    .sk-lead,
    .sk-from,
    .sk-wait {
        padding: 0 4px;
        font-size: 13px;
        line-height: 1.45;
        color: rgba(244, 242, 250, 0.64);
    }
    .sk-about {
        padding: 0 4px;
        font-size: 16px;
        line-height: 1.5;
        overflow-wrap: anywhere;
    }
    .sk-bad {
        padding: 0 4px;
        font-size: 13.5px;
        line-height: 1.45;
        color: #ff8a7a;
    }
    .sk-card {
        padding: 2px 10px;
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 18px;
        background: rgba(255, 255, 255, 0.05);
    }
    .sk-link {
        display: flex;
        align-items: center;
        gap: 10px;
        flex: none;
        min-height: 54px;
        margin: 0;
        padding-block: 0;
        padding-inline: 16px 6px;
        border: 1px solid rgba(167, 139, 250, 0.6);
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.05);
    }
    .sk-link :global(svg) {
        flex: none;
        color: #b9a6ff;
    }
    .sk-link input {
        flex: 1;
        min-width: 0;
        margin: 0;
        padding: 0;
        border: 0;
        outline: 0;
        background: transparent;
        box-shadow: none;
        font: inherit;
        font-size: 15px;
        color: #fff;
    }
    .sk-go,
    .sk-cta {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        margin: 0;
        border: 0;
        border-radius: 999px;
        background: linear-gradient(135deg, #8629fc, #4156f6);
        font: inherit;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .sk-go {
        flex: none;
        height: 42px;
        padding: 0 20px;
        font-size: 14.5px;
    }
    .sk-cta {
        flex: 1;
        height: 50px;
        padding: 0 20px;
        font-size: 15px;
    }
    .sk-go:disabled,
    .sk-cta:disabled,
    .sk-pill:disabled {
        opacity: 0.5;
        cursor: default;
    }
    .sk-foot {
        display: flex;
        flex: none;
        gap: 10px;
    }
    .sk-cancel {
        flex: none;
        height: 50px;
        margin: 0;
        padding: 0 22px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
        font: inherit;
        font-size: 15px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .sk-remove {
        flex: 1;
        color: #ff8a7a;
    }
    .sk-way {
        display: flex;
        align-items: center;
        gap: 12px;
        flex: none;
        margin: 0;
        padding: 13px 14px;
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 18px;
        background: rgba(255, 255, 255, 0.05);
        font: inherit;
        color: #fff;
        text-align: start;
        cursor: pointer;
    }
    .sk-disc {
        display: flex;
        align-items: center;
        justify-content: center;
        flex: none;
        width: 40px;
        height: 40px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
    }
    .sk-tx {
        display: flex;
        flex-direction: column;
        gap: 2px;
        flex: 1;
        min-width: 0;
    }
    .sk-t {
        font-size: 15px;
        font-weight: 700;
    }
    .sk-u {
        font-size: 13px;
        color: rgba(244, 242, 250, 0.64);
    }
    .sk-chev {
        display: flex;
        flex: none;
        color: rgba(255, 255, 255, 0.45);
    }
    :global([dir="rtl"]) .sk-chev {
        transform: scaleX(-1);
    }
    .sk-pill {
        flex: none;
        height: 34px;
        margin: 0;
        padding: 0 14px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        color: #fff;
        cursor: pointer;
    }
    .sk-read {
        align-self: center;
        flex: none;
        margin: 4px 0 0;
        padding: 6px 8px;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 13px;
        color: rgba(244, 242, 250, 0.64);
        text-decoration: underline;
        cursor: pointer;
    }
    .sk-path {
        padding: 0 4px;
        font-size: 12.5px;
        font-weight: 700;
        overflow-wrap: anywhere;
    }
    .sk-file {
        flex: none;
        margin: 0;
        padding: 10px 12px;
        border-radius: 12px;
        background: rgba(0, 0, 0, 0.28);
        font-size: 12px;
        line-height: 1.5;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        user-select: text;
    }
</style>
