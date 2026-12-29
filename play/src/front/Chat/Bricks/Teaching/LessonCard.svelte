<script lang="ts">
    import {
        customActivity,
        teacherTitle,
        creditAction,
        topicWords,
        numbered,
        previewOf,
        teachingTap,
        type Lesson,
        type Preview,
    } from "./lesson";

    export let card: Lesson;
    export let name: string;
    export let ar: boolean;
    export let disabled = false;
    export let send: (change: Record<string, unknown>) => Promise<unknown>;
    export let thank: (id: string, action: "thank" | "undo") => Promise<void>;
    export let openPage: () => void;

    let preview: Preview | null = null;
    let acknowledged = false;
    let editing = false;
    let draft = "";
    let expanded = false;
    let busy = false;
    let failed = false;
    $: locked = disabled || busy;
    $: did = card.kind === "learned" || card.kind === "credited" ? creditAction(card.title, ar, card.publicName) : "";
    $: if (card.kind !== "invitation" && preview) preview = null;
    const date = (value: string, arabic: boolean) =>
        new Date(value).toLocaleDateString(arabic ? "ar" : "en-GB", { day: "numeric", month: "long" });
    const total = (count: number, arabic: boolean) =>
        arabic ? `الشكر: ${count.toLocaleString("ar")}` : `${count} thanks`;

    async function choose(
        action: "ask" | "without" | "decline" | "never" | "dismiss" | "preview" | "teach" | "thank" | "undo"
    ) {
        if (disabled || busy) return;
        busy = true;
        failed = false;
        try {
            if (action === "preview" && card.kind === "invitation") {
                acknowledged = false;
                const value = await send({ id: card.id, action, ...(editing ? { steps: draft } : {}) });
                preview = previewOf(value);
                // eslint-disable-next-line require-atomic-updates -- one call at a time: "busy" holds off the next
                draft = preview.steps;
                // eslint-disable-next-line require-atomic-updates -- one call at a time: "busy" holds off the next
                editing = preview.marked.length > 0;
            } else if (action === "teach" && card.kind === "invitation" && !editing) {
                await send(teachingTap(card, preview, acknowledged));
            } else if (action === "ask" && card.kind === "offer") {
                await send({ action, id: card.id, question: card.question });
            } else if ((action === "thank" || action === "undo") && card.kind === "learned") {
                await thank(card.helpId, action);
            } else if (action === "decline" || action === "without" || action === "never" || action === "dismiss") {
                await send({ action, id: card.id });
            }
        } catch {
            failed = true;
            // eslint-disable-next-line require-atomic-updates -- one call at a time: "busy" holds off the next
            preview = null;
            // eslint-disable-next-line require-atomic-updates -- one call at a time: "busy" holds off the next
            editing = false;
        } finally {
            // eslint-disable-next-line require-atomic-updates -- one call at a time: "busy" holds off the next
            busy = false;
        }
    }
</script>

<section
    class="lesson"
    aria-busy={busy}
    dir={ar ? "rtl" : "ltr"}
    lang={ar ? "ar" : "en"}
    data-testid={"lesson-" + card.kind}
>
    {#if card.kind === "offer"}
        <h3>{ar ? "أسأل بريكات أصدقائك؟" : "Ask your friends’ Bricks?"}</h3>
        <div class="faces" aria-hidden="true"><i /><i /><i /></div>
        <p>{ar ? "لن يروا إلا هذا السؤال:" : "They see only this:"} “<bdi>{card.question}</bdi>”</p>
        <div class="actions">
            <button class="go" type="button" disabled={locked} on:click={() => choose("ask")}
                >{ar ? "اسألهم" : "Ask them"}</button
            >
            <button type="button" disabled={locked} on:click={() => choose("without")}
                >{ar ? "تابع من دونهم" : "Do it without"}</button
            >
        </div>
    {:else if card.kind === "invitation"}
        {#if !preview}
            <h3>
                {#if ar}بريك <bdi>{card.person}</bdi> يريد أن يتعلم مني{:else}<bdi>{card.person}</bdi>’s Brick wants to
                    learn from me{/if}
            </h3>
            {#if customActivity(card.title)}
                <p class="question"><bdi>{card.question}</bdi></p>
            {/if}
            <div class="item">
                <strong><bdi>{teacherTitle(card.title, ar)}</bdi></strong>
                <p>{ar ? "مهارة علّمتني إياها في" : "A skill you taught me,"} {date(card.taughtAt, ar)}</p>
            </div>
            <p>
                {ar
                    ? "الخطوات فقط. لا شيء من محادثاتك أو ملفاتك."
                    : "Only the steps. Nothing from your chats or files."}
            </p>
            <div class="actions">
                <button type="button" class="go" disabled={locked} on:click={() => choose("preview")}>
                    {#if ar}ما الذي سيصل إلى <bdi>{card.learner}</bdi>{:else}See what <bdi>{card.learner}</bdi> gets{/if}
                </button>
                <button type="button" disabled={locked} on:click={() => choose("decline")}
                    >{ar ? "ليس الآن" : "Not now"}</button
                >
            </div>
            <button type="button" disabled={locked} class="link" on:click={() => choose("never")}
                >{ar ? "لا تسألني مرة أخرى" : "Never ask me again"}</button
            >
        {:else}
            <h3>
                {#if ar}ما الذي سيصل إلى <bdi>{card.learner}</bdi>{:else}What <bdi>{card.learner}</bdi> gets{/if}
            </h3>
            <p><bdi>{teacherTitle(card.title, ar)}</bdi></p>
            {#if preview.cautions?.length}
                <p class="cautions" role="status">
                    {ar
                        ? "قد تكون هذه الكلمات أسماءً. راجعها قبل التعليم."
                        : "These could be names. Check them before teaching."}
                    {#each preview.cautions as word (word)}<mark><bdi>{word}</bdi></mark> {/each}
                </p>
            {/if}
            {#if editing}
                {#if preview.marked.length}
                    <p role="alert">
                        {ar ? "غيّر هذه الكلمات لحماية خصوصيتك." : "Change these words to protect your privacy."}
                        {#each preview.marked as word (word)}<mark><bdi>{word}</bdi></mark> {/each}
                    </p>
                {/if}
                <textarea
                    aria-label={ar ? "الخطوات" : "Steps"}
                    rows="5"
                    dir="auto"
                    bind:value={draft}
                    disabled={locked}
                />
                <div class="actions">
                    <button
                        type="button"
                        class="go"
                        disabled={locked || !draft.trim()}
                        on:click={() => choose("preview")}>{ar ? "تحقق من الخطوات" : "Check steps"}</button
                    >
                    <button type="button" disabled={locked} on:click={() => choose("decline")}
                        >{ar ? "ليس الآن" : "Not now"}</button
                    >
                </div>
            {:else}
                <ol class="steps" dir="auto" data-testid="reviewedSteps">
                    {#each numbered(preview.steps) as step, i (i)}<li>{step}</li>{/each}
                </ol>
                {#if preview.cautions?.length}
                    <label class="confirm">
                        <input type="checkbox" bind:checked={acknowledged} disabled={locked} />
                        <span
                            >{ar
                                ? "راجعت الكلمات المظلّلة وأريد إبقاءها."
                                : "I’ve checked the highlighted words and want to keep them."}</span
                        >
                    </label>
                {:else}
                    <p>
                        {#if ar}هذا كل ما سيصل إلى <bdi>{card.learner}</bdi>. لا أسماء ولا أسعار ولا ملفات لك.{:else}This
                            is all <bdi>{card.learner}</bdi> gets. No names, prices or files of yours.{/if}
                    </p>
                {/if}
                <p data-testid="publicLine">
                    {ar ? "في صفحة البريك: علّم" : "On the Brick page: Taught"} <bdi>{card.learner}</bdi>
                    <bdi>{creditAction(card.title, ar, preview.publicName)}</bdi>
                </p>
                <div class="actions">
                    <button
                        class="go"
                        type="button"
                        disabled={locked || (!!preview.cautions?.length && !acknowledged)}
                        on:click={() => choose("teach")}>{ar ? "علّم" : "Teach"} <bdi>{card.learner}</bdi></button
                    >
                    <button type="button" disabled={locked} on:click={() => choose("decline")}
                        >{ar ? "ليس الآن" : "Not now"}</button
                    >
                </div>
                <button
                    type="button"
                    class="link"
                    disabled={locked}
                    on:click={() => {
                        acknowledged = false;
                        editing = true;
                    }}>{ar ? "عدّل الخطوات" : "Change steps"}</button
                >
            {/if}
        {/if}
    {:else if card.kind === "waiting"}
        <p role="status">{ar ? "سألت. سأواصل العمل في هذه الأثناء." : "I’ve asked. I’ll keep working while I wait."}</p>
    {:else if card.kind === "nobody"}
        <p role="status">
            {ar
                ? "لم يستطع أحد تعليمي هذه المرة. تحقّق من تقديراتي قبل استخدامها."
                : "Nobody could teach me this time. Please check my estimates before using them."}
        </p>
        <button class="link" type="button" disabled={locked} on:click={() => choose("dismiss")}
            >{ar ? "إغلاق" : "Dismiss"}</button
        >
    {:else if card.kind === "learned"}
        <h3>{ar ? "مهارة جديدة:" : "New skill:"} <bdi>{card.publicName ?? topicWords(card.title, ar)}</bdi></h3>
        <p>
            {#if ar}تعلّمتها من <bdi>{card.teacher}</bdi>، بريك <bdi>{card.person}</bdi>. أستطيع القيام بها بنفسي الآن.{:else}Learned
                from <bdi>{card.teacher}</bdi>, <bdi>{card.person}</bdi>’s Brick. I can do it by myself now.{/if}
        </p>
        {#if expanded}
            <ol class="steps" dir="auto">
                {#each numbered(card.steps) as step, i (i)}<li>{step}</li>{/each}
            </ol>
        {/if}
        <div class="actions">
            <button
                class="go"
                type="button"
                disabled={locked}
                on:click={() => choose(card.kind === "learned" && card.thanked ? "undo" : "thank")}
            >
                {card.thanked ? (ar ? "التراجع عن الشكر" : "Take back thanks") : ar ? "قل شكرًا" : "Say thanks"}
            </button>
            <button type="button" aria-expanded={expanded} on:click={() => (expanded = !expanded)}
                >{expanded ? (ar ? "أخفِ الخطوات" : "Hide steps") : ar ? "عرض الخطوات" : "See the steps"}</button
            >
        </div>
        <p>
            {#if ar}يظهر شكرك باسمك على صفحتي <bdi>{card.person}</bdi> و<bdi>{card.teacher}</bdi>.{:else}Your thanks
                show on <bdi>{card.person}</bdi>’s page and <bdi>{card.teacher}</bdi>’s, with your name.{/if}
        </p>
        <p>
            {ar ? "علّم" : "Taught"} <bdi>{name}</bdi> <bdi>{did}</bdi>
        </p>
    {:else if card.kind === "credited"}
        <p>
            {#if ar}شكرك <bdi>{card.person}</bdi>. تعلّم <bdi>{card.learner}</bdi>
                <bdi>{card.publicName ? did : topicWords(card.title, ar)}</bdi>.{:else}<bdi>{card.person}</bdi>
                said thanks. <bdi>{card.learner}</bdi> learned <bdi>{did}</bdi>.{/if}
        </p>
        <div class="credit">
            <div><i aria-hidden="true" /><strong><bdi>{name}</bdi></strong>{total(card.brickThanks, ar)}</div>
            <div><b aria-hidden="true">◎</b><strong>{ar ? "أنت" : "You"}</strong>{total(card.personThanks, ar)}</div>
        </div>
        <p class="both">{ar ? "يظهر في صفحتيكما." : "It’s on both your pages."}</p>
        <button type="button" class="wide" on:click={openPage}
            >{#if ar}عرض صفحة <bdi>{name}</bdi>{:else}See <bdi>{name}</bdi>’s page{/if}</button
        >
        <button type="button" class="link" disabled={locked} on:click={() => choose("dismiss")}
            >{ar ? "إغلاق" : "Dismiss"}</button
        >
    {/if}
    {#if failed}<p role="alert">
            {ar
                ? "تعذّر تأكيد اختيارك. راجع البطاقة وحاول مجددًا."
                : "I couldn’t confirm your choice. Check the card and try again."}
        </p>{/if}
</section>

<style>
    .lesson {
        font: inherit;
        font-size: 14px;
        line-height: 1.5;
        overflow-wrap: anywhere;
        text-align: start;
        box-sizing: border-box;
        max-width: 360px;
        margin-block: 8px;
        margin-inline: 16px;
        padding: 15px;
        border-radius: 18px;
        border: 1px solid #524073;
        color: #fff;
        background: linear-gradient(155deg, #241f35, #1e192c);
    }
    .lesson h3 {
        font-size: 17px;
        line-height: 1.3;
        color: inherit;
        margin: 0 0 8px;
        font-weight: 700;
    }
    .lesson p {
        font-size: 14px;
        color: #c9c4d6;
        margin: 5px 0;
    }
    .lesson[lang="ar"] p {
        font-size: 15px;
    }
    .actions,
    .faces,
    .credit {
        display: flex;
        gap: 8px;
        flex-wrap: wrap;
        margin-block: 12px 4px;
    }
    .faces {
        gap: 0;
        margin-inline-start: 6px;
    }
    i,
    b {
        display: grid;
        place-items: center;
        border-radius: 100%;
        width: 38px;
        height: 38px;
        background: #186366;
        color: white;
        font-size: 22px;
    }
    .faces i {
        margin-inline-start: -6px;
        border: 2px solid #231d33;
    }
    i::before {
        content: "";
        display: block;
        width: 22px;
        height: 15px;
        border-radius: 2px;
        background: linear-gradient(#10182d, #10182d) 5px 6px/2px 5px no-repeat,
            linear-gradient(#10182d, #10182d) 15px 6px/2px 5px no-repeat, linear-gradient(#49ead2 25%, #0cafab 25%);
    }
    i:nth-child(2) {
        filter: hue-rotate(205deg);
    }
    i:nth-child(3) {
        filter: hue-rotate(140deg);
    }
    .item,
    .steps,
    textarea {
        border: 0;
        border-radius: 12px;
        background: #110e1c;
        box-sizing: border-box;
        color: #fff;
        display: block;
        width: 100%;
        padding: 12px;
        font: inherit;
        margin-block: 10px;
        resize: vertical;
    }
    ol.steps {
        list-style: decimal;
        padding-inline-start: 34px;
    }
    .steps {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        line-height: 1.8;
    }
    .confirm {
        display: flex;
        align-items: center;
        min-height: 44px;
        gap: 8px;
        cursor: pointer;
    }
    .confirm input {
        flex: none;
        width: 44px;
        height: 44px;
        margin: 0;
        cursor: pointer;
        accent-color: #824df5;
    }
    @media (forced-colors: none) {
        .confirm input {
            appearance: none;
            display: grid;
            place-content: center;
            background: transparent;
            border: none;
            padding: 0;
        }
        .confirm input::before {
            content: "";
            width: 21px;
            height: 21px;
            border: 2px solid #bcb0dc;
            border-radius: 6px;
            display: grid;
            place-content: center;
        }
        .confirm input:checked::before {
            content: "✓";
            font: bold 16px/1 sans-serif;
            color: #fff;
            background: #6842e4;
        }
    }
    .confirm input:focus-visible {
        outline: 2px solid #fff;
        outline-offset: 2px;
    }
    .cautions mark {
        background: #d6caff;
    }
    mark {
        margin-inline: 2px;
        box-decoration-break: clone;
        color: #181222;
        background: #fcd8b0;
        border-radius: 4px;
        padding: 0 3px;
    }
    button {
        background: #322d40;
        min-height: 44px;
        min-width: 44px;
        color: inherit;
        padding: 8px 14px;
        border: 1px solid #423b52;
        border-radius: 99px;
        font-size: 14px;
        font-weight: 650;
        cursor: pointer;
    }
    button:disabled {
        opacity: 0.65;
    }
    button:focus-visible,
    textarea:focus-visible {
        outline: 2px solid #fff;
        outline-offset: 3px;
    }
    button.go {
        flex: 1;
        background: linear-gradient(110deg, #8224f0, #3d4ff2);
        border: none;
    }
    button.link {
        display: block;
        margin: 0 auto;
        font-weight: 500;
        font-size: 13px;
        background: transparent;
        color: #ddd0ff;
        border: 0;
    }
    .wide {
        width: 100%;
    }
    .credit {
        justify-content: center;
        gap: 28px;
        text-align: center;
        color: #cebaff;
    }
    .credit div {
        display: grid;
        justify-items: center;
        gap: 4px;
    }
    .credit strong {
        color: white;
    }
    .both {
        text-align: center;
    }
</style>
