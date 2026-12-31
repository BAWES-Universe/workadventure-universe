<script lang="ts">
    import { onMount, tick } from "svelte";
    import BrickPicture from "../Chat/Bricks/BrickPicture.svelte";
    import { choices, gameLink, latestPage, roomPath, type Change, type Page, type Work } from "./model";
    import { words } from "./words";
    import Glyph from "./Glyph.svelte";
    import type { ReadPage } from "./api";

    export let id: string;
    export let language: string;
    export let read: ReadPage;
    export let watch: (refresh: () => void) => () => void;
    export let sayHi: () => Promise<void>;
    export let back: () => void;
    export let openWork: (item: Work, maker: string) => Promise<void>;
    export let hasLibrary: boolean;

    const colour: Record<string, string> = {
        orange: "#d87927",
        red: "#d74758",
        amber: "#dca22d",
        lime: "#98b854",
        green: "#3d996a",
        teal: "#16918f",
        sky: "#4babbf",
        blue: "#4464c4",
        violet: "#8c58be",
        pink: "#cb649a",
        white: "#ccccd5",
        charcoal: "#494652",
    };
    const latest = latestPage();
    let panel: HTMLElement;
    let closeButton: HTMLButtonElement;
    let dialog: HTMLDialogElement;
    let selected: string | undefined;
    let page: Page | null | undefined;
    let failed = false;
    let changing = false;
    let expanded = false;
    let note = "";

    $: t = words(language);
    $: home = roomPath(page?.visit?.url, window.location.origin);
    $: options = t.options(page?.name ?? "");
    type Row = { id: string; title: string; subtitle: string; hidden?: boolean };
    let groups: { label: string; skill: boolean; lines: Row[] }[];
    $: groups = [
        {
            label: t.good,
            skill: true,
            lines: (page?.skills ?? []).map((line) => ({
                ...line,
                title: t.skillTitle(line),
                subtitle: t.skillSubtitle(line),
            })),
        },
        {
            label: t.helped,
            skill: false,
            lines: (page?.helped ?? []).map((line) => ({
                ...line,
                title: t.helpTitle(line),
                subtitle: t.helpSubtitle(line),
            })),
        },
    ];
    $: chosen = groups.flatMap((g) => g.lines).find((line) => line.id === selected);
    $: if (dialog?.open && (!page?.own || (selected && !chosen))) dialog.close();

    function update(change?: Change) {
        if (changing || (document.hidden && !change)) return;
        changing = !!change;
        void latest.read(
            () => read(id, change),
            (next) => {
                page = next;
                changing = false;
                failed = false;
                if (change) dialog.close();
            },
            () => {
                // If access cannot be rechecked, even a previously shown picture must disappear.
                page = undefined;
                failed = true;
                changing = false;
                dialog.close();
            }
        );
    }

    function foreground() {
        if (document.hidden) {
            latest.stop();
            page = undefined;
            changing = false;
            dialog.close();
        } else update();
    }

    onMount(() => {
        closeButton.focus();
        const stop = watch(() => update());
        return () => {
            latest.stop();
            stop();
        };
    });

    async function sheet(lineId?: string) {
        selected = lineId;
        await tick();
        if (!panel || !page?.own) return;
        const rect = panel.getBoundingClientRect();
        dialog.style.left = rect.left + "px";
        dialog.style.bottom = Math.max(0, window.innerHeight - rect.bottom) + "px";
        dialog.style.width = rect.width + "px";
        dialog.style.maxHeight = rect.height + "px";
        dialog.showModal();
    }

    async function share() {
        const url = gameLink(window.location.origin, id);
        note = "";
        try {
            if (navigator.share) await navigator.share({ url });
            else {
                await navigator.clipboard.writeText(url);
                note = t.copied;
            }
        } catch (error) {
            if (!(error instanceof DOMException && error.name === "AbortError")) note = t.sharingFailed;
        }
    }

    function missingImage(event: Event) {
        if (event.currentTarget instanceof HTMLImageElement) event.currentTarget.hidden = true;
    }

    function keydown(event: KeyboardEvent) {
        if (event.key !== "Escape" || dialog.open || !panel.contains(document.activeElement)) return;
        event.stopPropagation();
        back();
    }

    function action(callback: () => Promise<void>) {
        note = "";
        void callback().catch(() => (note = t.failed));
    }
</script>

<svelte:window
    on:keydown={keydown}
    on:online={() => update()}
    on:focus={() => update()}
    on:resize={() => dialog?.close()}
/>
<svelte:document on:visibilitychange={foreground} />

<section class="brick-page" bind:this={panel} dir={t.rtl ? "rtl" : "ltr"} lang={t.lang} aria-label={t.itsPage}>
    <div class="bar">
        <button type="button" aria-label={t.back} on:click={back} bind:this={closeButton}
            ><span class="reverse"><Glyph icon="back" /></span></button
        >
        {#if page}<button type="button" aria-label={t.share} on:click={share}><Glyph icon="share" /></button>{/if}
    </div>
    <div class="scroll">
        {#if page}
            {@const brick = page}
            <div
                class="cover"
                style:background-color={colour[brick.look?.replace("brick-", "") ?? ""] ?? colour.orange}
            >
                {#if home && brick.visit?.picture?.startsWith("https://")}
                    <img alt="" src={brick.visit.picture} referrerpolicy="no-referrer" on:error={missingImage} />
                {/if}
                {#if brick.look}<div class="portrait"><BrickPicture look={brick.look} size={52} /></div>{/if}
            </div>
            <header>
                <h1 dir="auto">{brick.name}</h1>
                {#if brick.description}<p dir="auto">{brick.description}</p>{/if}
                <p>{t.since(brick.ownerName, brick.since)}</p>
                {#if brick.madeBy || brick.madeCount}
                    <p>
                        {brick.madeBy ? t.madeBy(brick.madeBy) : ""}{brick.madeBy && brick.madeCount
                            ? " · "
                            : ""}{brick.madeCount ? t.made(brick.madeCount) : ""}
                    </p>
                {/if}
                {#if brick.thanks}
                    <div class="thanks">
                        <Glyph icon="heart" size={17} /><strong>{t.thanks(brick.thanks)}</strong>
                        {t.people(brick.people)}
                    </div>
                {/if}
                {#if !brick.own}
                    <div class="visit">
                        <button type="button" class="primary" on:click={() => action(sayHi)}
                            ><Glyph icon="message" />{t.hello}</button
                        >
                        {#if home}<a href={home}><Glyph icon="pin" />{t.visit}</a>{/if}
                    </div>
                {/if}
            </header>
            <div role="status">{note}</div>
            {#if brick.own && !brick.skills.length && !brick.helped.length && !brick.work.length}
                <div class="card empty">
                    <h2>{t.empty}</h2>
                    <p>{t.emptyBody(brick.name)}</p>
                </div>
            {:else if brick.own && brick.visibility}
                <div class="card owner">
                    <p>{t.auto}</p>
                    <button type="button" aria-haspopup="dialog" on:click={() => sheet()}>
                        <span>{t.audience}</span><strong>{options[brick.visibility][0]}</strong>
                        <span class="forward"><Glyph icon="back" size={16} /></span>
                    </button>
                </div>
            {/if}
            {#each groups as group (group.label)}
                {#if group.lines.length}
                    <div class="part">
                        <h2>{group.label}</h2>
                        <ul class="card">
                            {#each group.lines as line (line.id)}
                                <li>
                                    <span class="badge"><Glyph icon={group.skill ? "skill" : "heart"} /></span>
                                    <div class="line">
                                        <strong>{line.title}</strong>
                                        <p>{line.subtitle}{line.hidden ? " · " + t.hidden : ""}</p>
                                    </div>
                                    {#if brick.own}
                                        <button
                                            type="button"
                                            class="dots"
                                            aria-label={(line.hidden ? t.show : t.hide) + " · " + line.title}
                                            aria-haspopup="dialog"
                                            on:click={() => sheet(line.id)}><Glyph icon="dots" /></button
                                        >
                                    {/if}
                                </li>
                            {/each}
                        </ul>
                    </div>
                {/if}
            {/each}
            {#if brick.work.length}
                <div class="part">
                    <div class="all">
                        <h2>{t.work}</h2>
                        {#if brick.work.length > 3}
                            <button type="button" aria-expanded={expanded} on:click={() => (expanded = !expanded)}
                                >{expanded ? t.less : t.all(brick.work.length)}</button
                            >
                        {/if}
                    </div>
                    <div class="tiles">
                        {#each expanded ? brick.work : brick.work.slice(0, 3) as item (item.id)}
                            <button
                                type="button"
                                disabled={!!item.teamId && !hasLibrary}
                                on:click={() => action(() => openWork(item, brick.name))}
                            >
                                <span class="picture">
                                    <Glyph icon="file" size={25} />
                                    {#if item.picture?.startsWith("https://")}
                                        {#key item.picture}
                                            <img
                                                src={item.picture}
                                                loading="lazy"
                                                referrerpolicy="no-referrer"
                                                alt=""
                                                on:error={missingImage}
                                            />
                                        {/key}
                                    {/if}
                                </span>
                                <span dir="auto">{item.title}</span>
                                {#if item.teamId}<span>{t.team}</span>{/if}
                            </button>
                        {/each}
                    </div>
                </div>
            {/if}
        {:else}
            <div class="missing" role="status">
                <span class="badge"><Glyph icon="brick" size={31} /></span>
                {#if failed}
                    <p>{t.failed}</p>
                    <button type="button" on:click={() => update()}>{t.retry}</button>
                {:else if page === null}
                    <h2>{t.unavailable}</h2>
                    <p>{t.unavailableBody}</p>
                    <button type="button" on:click={back}>{t.back}</button>
                {:else}
                    <p>{t.loading}</p>
                {/if}
            </div>
        {/if}
    </div>
    <dialog bind:this={dialog} aria-labelledby="brick-sheet-title" on:close={() => (selected = undefined)}>
        {#if page?.own}
            <div class="handle" />
            <button type="button" class="close" aria-label={t.close} on:click={() => dialog.close()}
                ><Glyph icon="close" /></button
            >
            {#if chosen}
                {@const row = chosen}
                <h2 id="brick-sheet-title">{row.title}</h2>
                <p>{row.subtitle}</p>
                <button
                    type="button"
                    class="toggle"
                    disabled={changing}
                    on:click={() => update({ lineId: row.id, hidden: !row.hidden })}
                >
                    <Glyph icon={row.hidden ? "show" : "hide"} />{row.hidden ? t.show : t.hide}
                </button>
                {#if !row.hidden}<p class="undo">{t.undo}</p>{/if}
            {:else}
                <h2 id="brick-sheet-title">{t.audienceFor(page.name)}</h2>
                {#each choices as choice (choice)}
                    <button
                        type="button"
                        class="option"
                        aria-pressed={page.visibility === choice}
                        disabled={changing}
                        on:click={() => update({ visibility: choice })}
                    >
                        <span class="badge"><Glyph icon={choice === "onlyMe" ? "lock" : "people"} /></span>
                        <span class="line"
                            ><strong>{options[choice][0]}</strong><small>{options[choice][1]}</small></span
                        >
                        {#if page.visibility === choice}<Glyph icon="check" />{/if}
                    </button>
                {/each}
            {/if}
        {/if}
    </dialog>
</section>

<style>
    .brick-page {
        position: relative;
        isolation: isolate;
        flex: 1;
        width: 100%;
        min-height: 0;
        overflow: hidden;
        background: #16141f;
        color: #faf8ff;
        font: 14px/1.4 Inter, system-ui, sans-serif;
        overflow-wrap: anywhere;
        container-type: inline-size;
        pointer-events: auto;
    }
    .scroll {
        position: absolute;
        inset: 0;
        overflow-y: auto;
        scrollbar-width: thin;
        overscroll-behavior: contain;
        padding-bottom: calc(30px + env(safe-area-inset-bottom));
    }
    h1,
    h2,
    p,
    ul,
    li,
    button,
    a {
        color: inherit;
        text-transform: none;
        letter-spacing: normal;
        font: inherit;
        margin: 0;
        padding: 0;
    }
    p,
    small {
        color: #b8b5c3;
    }
    button,
    a {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        /* WCAG 2.5.5 https://www.w3.org/WAI/WCAG22/Understanding/target-size.html */
        min-width: 44px;
        min-height: 44px;
        border-radius: 999px;
        border: 1px solid #ffffff14;
        padding: 0 17px;
        cursor: pointer;
        font-size: 13px;
        font-weight: 600;
        background: #ffffff13;
        text-decoration: none;
    }
    button:hover:not(:disabled),
    a:hover {
        background-color: #ffffff25;
    }
    button:focus-visible,
    a:focus-visible {
        outline: 3px solid #cbbeff;
        outline-offset: -3px;
    }
    button:disabled {
        cursor: default;
    }
    .bar,
    .visit,
    .thanks,
    .all,
    li,
    .badge,
    .picture,
    .reverse,
    .forward {
        display: flex;
        align-items: center;
        justify-content: center;
    }
    .bar {
        position: absolute;
        z-index: 1;
        top: max(12px, env(safe-area-inset-top));
        inset-inline: 12px;
        justify-content: space-between;
        pointer-events: none;
    }
    .bar button,
    .close {
        padding: 0;
        pointer-events: auto;
        background: #0f0d15b8;
        border: none;
    }
    .forward,
    [dir="rtl"] .reverse {
        transform: rotate(180deg);
    }
    [dir="rtl"] .forward {
        transform: none;
    }
    .cover {
        position: relative;
        height: clamp(140px, 59cqw, 275px);
        overflow: hidden;
    }
    img {
        position: absolute;
        width: 100%;
        height: 100%;
        inset: 0;
        object-fit: cover;
    }
    .portrait {
        position: absolute;
        inset-inline-start: 50%;
        top: 62%;
        transform: translate(-50%, -50%);
        filter: drop-shadow(0 3px 4px #08061073);
        z-index: 1;
    }
    [dir="rtl"] .portrait {
        transform: translate(50%, -50%);
    }
    .cover::after {
        content: "";
        position: absolute;
        inset: 0;
        background: linear-gradient(transparent 38%, #16141f26 57%, #16141f 100%);
    }
    header {
        position: relative;
        margin: -34px 18px 0;
        text-align: center;
    }
    h1 {
        font-size: 27px;
        font-weight: 700;
        line-height: 1.25;
        margin-bottom: 3px;
    }
    .thanks {
        gap: 7px;
        margin: 14px auto 0;
        padding: 9px 17px;
        width: fit-content;
        border-radius: 999px;
        font-size: 13px;
        background: #2b253e;
        color: #c8c1d9;
    }
    .thanks strong {
        color: white;
    }
    .visit {
        margin-top: 14px;
        gap: 10px;
    }
    .primary {
        background: linear-gradient(100deg, #8629fc, #4156f6);
        box-shadow: 0 8px 18px #6423c747;
    }
    .part,
    .empty,
    .owner {
        margin: 20px 18px 0;
    }
    .card {
        border: 1px solid #ffffff10;
        background: #22202b;
        border-radius: 18px;
    }
    .owner {
        padding: 14px 14px 2px;
    }
    .owner p {
        color: #f2f0f8;
        font-size: 13px;
        padding-bottom: 12px;
    }
    .owner button {
        width: 100%;
        padding: 0;
        background: none;
        border: none;
        border-radius: 0;
        border-top: 1px solid #ffffff12;
        text-align: start;
        font-weight: normal;
        color: #c7c2d3;
    }
    .owner strong {
        flex: 1;
        text-align: end;
        color: white;
    }
    .empty,
    .missing,
    .undo,
    [role="status"] {
        text-align: center;
    }
    .empty {
        padding: 25px 18px;
    }
    .empty h2,
    dialog h2 {
        font-size: 17px;
        font-weight: 700;
        margin-block-end: 5px;
    }
    .missing {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        min-height: 100%;
        padding: 72px 16px;
        gap: 8px;
    }
    .missing .badge {
        width: 72px;
        height: 72px;
        border-radius: 24px;
    }
    .missing h2 {
        font-size: 21px;
        font-weight: 700;
        margin-top: 10px;
    }
    .missing button {
        margin-top: 12px;
    }
    .part h2,
    .all button {
        font-size: 13px;
        font-weight: 650;
        color: #c7b9ff;
    }
    .part h2 {
        margin-block-end: 9px;
    }
    ul {
        list-style: none;
        padding-inline: 12px;
    }
    li {
        gap: 12px;
        min-height: 65px;
        padding-block: 8px;
    }
    li + li,
    .option {
        border-top: 1px solid #ffffff12;
    }
    .badge {
        flex: none;
        width: 42px;
        height: 42px;
        border-radius: 13px;
        background: #342e49;
        color: #cfc0ff;
    }
    .line {
        flex: 1;
        min-width: 0;
    }
    .line strong {
        display: block;
        font-weight: 600;
        font-size: 15px;
        color: #fff;
    }
    .line p,
    .line small {
        font-size: 13px;
    }
    .dots,
    .all button,
    .tiles button {
        background: none;
        padding: 0;
        border: none;
    }
    .dots {
        color: #bdb6c9;
        margin-inline-end: -8px;
    }
    .all {
        justify-content: space-between;
    }
    .all button {
        margin-block: -14px -5px;
    }
    .tiles {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 10px;
    }
    .tiles button {
        flex-direction: column;
        align-items: stretch;
        justify-content: start;
        border-radius: 12px;
        text-align: start;
        gap: 4px;
        font-weight: 500;
    }
    .picture {
        aspect-ratio: 1.6;
        overflow: hidden;
        position: relative;
        background: #332d46;
        border-radius: 12px;
        color: #c7b9ff;
    }
    dialog {
        position: fixed;
        inset: auto;
        margin: 0;
        max-width: 100vw;
        padding: 8px 16px calc(26px + env(safe-area-inset-bottom));
        border: 0;
        border-radius: 24px 24px 0 0;
        color: inherit;
        background: linear-gradient(#262234, #171421);
        overflow: auto;
        box-sizing: border-box;
    }
    dialog::backdrop {
        background: #05020eb5;
    }
    dialog h2 {
        padding-inline-end: 44px;
    }
    .handle {
        height: 5px;
        width: 49px;
        background: #ffffff35;
        margin: 0 auto 18px;
        border-radius: 10px;
    }
    .close {
        position: absolute;
        top: 13px;
        inset-inline-end: 10px;
        background: none;
    }
    .toggle {
        margin-block: 20px 12px;
        min-height: 52px;
        width: 100%;
    }
    .option {
        width: 100%;
        padding: 10px 0;
        background: none;
        text-align: start;
        color: #bb9bff;
        border: none;
        border-radius: 0;
        border-top: 1px solid #ffffff10;
        font-weight: 400;
        gap: 12px;
    }
    .option .badge {
        border-radius: 50%;
    }
    @container (max-width: 335px) {
        .part,
        .owner,
        .empty {
            margin-inline: 10px;
        }
        .line strong {
            font-size: 14px;
        }
        li {
            gap: 8px;
        }
    }
</style>
