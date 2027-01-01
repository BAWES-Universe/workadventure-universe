<script lang="ts">
    import { onDestroy } from "svelte";
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { ADMIN_URL } from "../../../Enum/EnvironmentVariable";
    import Cover from "../Cover.svelte";
    import { modalVisibilityStore } from "../../../Stores/ModalStore";
    import { openProject } from "../../DailyPublishing/calendar";
    import { makerPage, webAddress, type Collection, type Entry } from "./api";
    import ShareAddress from "./ShareAddress.svelte";
    import { IconPencil } from "@wa-icons";

    // Types the entry each slot receives (let:entry). Svelte reads this interface; nothing in the script does.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    interface $$Slots {
        default: { entry: Entry };
    }
    export let handle: string | undefined;
    export let showCollection: (collection: Collection) => void;
    $: w = savedWords($locale);
    let attempt = 0;
    // Without a handle this is your own page, as others see it. Its name, words, links and address are your Orbit profile,
    // so Edit opens that. The module that opens Orbit reaches much of the game, so it is loaded only here.
    const orbit = () => import("../../../external-modules/admin-api/index");
    let canEdit = false;
    if (!handle) void orbit().then((module) => (canEdit = module.canOpenOrbit()));
    async function edit() {
        const [{ openOrbitPage }, { EDIT_VISIT_CARD_PAGE }] = await Promise.all([
            orbit(),
            import("../../../Chat/Components/UserList/PersonNavigation"),
        ]);
        openOrbitPage(EDIT_VISIT_CARD_PAGE);
    }
    // Your page is read again once Orbit closes: what was saved there shows at once.
    let covered = false;
    onDestroy(
        modalVisibilityStore.subscribe((open) => {
            if (covered && !open && !handle) attempt++;
            covered = open;
        })
    );
</script>

{#key attempt}
    {#await makerPage(handle ? { action: "get", handle } : { action: "preview" })}
        <progress aria-label={w.maker} />
    {:then maker}
        {@const work = maker.items.filter(
            (entry) =>
                entry.kind !== "artifact" ||
                entry.subjectId !== maker.pin?.artifactId ||
                entry.version !== maker.pin?.version
        )}
        <div class="stack" data-testid="publicMaker">
            <div class="person">
                <span class="avatar" aria-hidden="true">
                    {#each maker.picture as layer, position (position)}
                        {@const src = webAddress(layer)}
                        {#if src}<img {src} alt="" loading="lazy" draggable="false" referrerpolicy="no-referrer" />{/if}
                    {:else}
                        {maker.name.slice(0, 1)}
                    {/each}
                </span>
                <div>
                    <h2><bdi>{maker.name}</bdi></h2>
                    {#if maker.bio}<p class="bio" dir="auto">{maker.bio}</p>{/if}
                    {#if maker.links?.length}
                        <div class="links">
                            {#each maker.links as link, position (position)}
                                {@const href = webAddress(link.url)}
                                {#if href && link.label.trim()}
                                    <a {href} target="_blank" rel="noopener noreferrer nofollow ugc" dir="auto"
                                        >{link.label}</a
                                    >
                                {/if}
                            {/each}
                        </div>
                    {/if}
                </div>
            </div>
            {#if handle}
                <div class="buttons">
                    {#if ADMIN_URL}
                        <a
                            href={ADMIN_URL.replace(/\/+$/, "") + "/makers/" + encodeURIComponent(maker.handle)}
                            target="_blank"
                            rel="noopener noreferrer">{w.profile}</a
                        >
                    {/if}
                    <ShareAddress resource={{ maker }} />
                </div>
            {:else if canEdit}
                <div class="buttons">
                    <button type="button" class="pill edit" data-testid="editMyPage" on:click={edit}>
                        <IconPencil font-size="16" />
                        {w.edit}
                    </button>
                </div>
            {/if}
            {#if maker.pin}
                {@const pin = maker.pin}
                <h3>{w.pinned}</h3>
                <div class="tiles">
                    <button type="button" class="pin" on:click={() => openProject({ ...pin, makerName: maker.name })}>
                        <Cover
                            item={{ subjectId: pin.artifactId, version: pin.version, pictures: pin.pictures }}
                            format={pin.kind === "app" || pin.kind === "markdown" || pin.kind === "svg"
                                ? pin.kind
                                : "page"}
                        />
                        <bdi>{pin.title}</bdi>
                        {#if pin.why}<small dir="auto">{pin.why}</small>{/if}
                        <small><bdi>{maker.name}</bdi></small>
                    </button>
                </div>
            {/if}
            {#if work.length}
                <h3>{w.work}</h3>
                <div class="tiles">
                    {#each work as entry (entry.kind + entry.subjectId)}
                        <slot {entry} />
                    {/each}
                </div>
            {/if}
            {#if maker.collections.length}
                <h3>{w.collections}</h3>
                {#each maker.collections as collection (collection.id)}
                    <button class="row" type="button" on:click={() => showCollection(collection)}>
                        <span class="collection-cover" aria-hidden="true" />
                        <span><bdi>{collection.title}</bdi><small>{collection.intro}</small></span>
                    </button>
                {/each}
            {/if}
        </div>
    {:catch}
        <p role="alert">{w.failed}</p>
        <button type="button" on:click={() => attempt++}>{w.retry}</button>
    {/await}
{/key}

<style>
    .buttons a {
        flex: 1 1 auto;
        text-align: center;
        color: inherit;
        font-weight: 600;
        padding: 10px 13px;
        border-radius: 30px;
        text-decoration: none;
        background: #ffffff0e;
        border: 1px solid var(--edge);
    }
    .buttons button.edit {
        display: inline-flex;
        flex: none;
        align-items: center;
        gap: 6px;
    }
    button.pin {
        display: grid;
        gap: 4px;
        padding: 0;
        background: transparent;
        border: 0;
        text-align: start;
    }
    .person {
        display: flex;
        align-items: center;
        gap: 13px;
        margin-block: 4px;
    }
    .links {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 14px;
        margin-top: 6px;
        overflow-wrap: anywhere;
    }
    .links a {
        color: #c6b9ff;
        font-weight: 600;
        text-decoration: none;
    }
    .links a:hover,
    .links a:focus-visible {
        text-decoration: underline;
    }
    .avatar {
        width: 64px;
        height: 64px;
        display: grid;
        place-items: center;
        border-radius: 15px;
        position: relative;
        background: #26233a;
        overflow: hidden;
        flex: none;
        font-size: 24px;
    }
    .avatar img {
        position: absolute;
        width: 300%;
        height: 400%;
        max-width: none;
        inset-block-start: 0;
        left: -100%;
        image-rendering: pixelated;
    }
</style>
