<script lang="ts">
    // The Objects panel: search, categories, pictures with names, "Add your own", and the settings of an object you
    // tapped on the map. Picking an object starts placing it; on phones the panel steps aside while you place.
    import { onDestroy } from "svelte";
    import { readable } from "svelte/store";
    import type { EntityPrefab } from "@workadventure/map-editor";
    import { LL } from "../../../../i18n/i18n-svelte";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import type { EntityVariant } from "../../../Phaser/Game/MapEditor/Entities/EntityVariant";
    import { mobileLayoutStore } from "../../../Stores/MobileLayoutStore";
    import { gameSceneStore } from "../../../Stores/GameSceneStore";
    import {
        mapEditorDeleteCustomEntityEventStore,
        mapEditorEntityModeStore,
        mapEditorModifyCustomEntityEventStore,
        mapEditorReplaceCustomEntityPictureEventStore,
        mapEditorSelectedEntityPrefabStore,
        mapEditorSelectedEntityStore,
        mapEditorVisibilityStore,
        selectCategoryStore,
    } from "../../../Stores/MapEditorStore";
    import {
        editObjectsViewStore,
        editPickedVariantStore,
        editRecentObjectsStore,
    } from "../../../Stores/EditModeStore";
    import EntityPropertiesEditor from "../EntityEditor/EntityPropertiesEditor.svelte";
    import USelect from "../../UI/USelect.svelte";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import { mapEditorActivatedForThematics, userIsConnected } from "../../../Stores/MenuStore";
    import PanelHeader from "./PanelHeader.svelte";
    import ObjectTile from "./ObjectTile.svelte";
    import UploadGuide from "./UploadGuide.svelte";
    import UploadVariants from "./UploadVariants.svelte";
    import UploadList from "./UploadList.svelte";
    import ReplacePicture from "./ReplacePicture.svelte";
    import { replaceMessage } from "./replacePicture";
    import { hasCopyHereOutsideViewerRights, uploadOwnerView } from "./uploadOwner";
    import { describePlacedIn } from "./uploadCopies";
    import type { PlacedIn } from "./uploadCopies";
    import type { Viewer } from "./uploadOwner";
    import { IconCloudUpload, IconPencil, IconRefresh, IconSearch } from "@wa-icons";

    const CUSTOM = "Custom";
    const PREVIEW_COUNT = 6;

    // The objects of the room on screen, followed when the room changes. While the map changes there may be no scene,
    // and the panel then shows no objects.
    $: variantsStore =
        ($gameSceneStore ?? gameManager.tryGetCurrentGameScene())
            ?.getEntitiesCollectionsManager()
            .getEntitiesPrefabsVariantStore() ?? readable<EntityVariant[]>([]);

    // Who is looking (#1628): map editors manage every upload; someone signed in with a place of their own to edit,
    // such as their desk, may upload too and manage their own uploads. Guests can't upload.
    $: scene = $gameSceneStore ?? gameManager.tryGetCurrentGameScene();
    $: viewer = {
        uuid: localUserStore.getLocalUser()?.uuid,
        name: gameManager.getPlayerName() ?? "",
        canEditMap: scene?.connection?.userCanEdit ?? false,
        tags: scene?.connection?.getAllTags() ?? [],
    } satisfies Viewer;
    $: canUpload = viewer.canEditMap || ($userIsConnected && $mapEditorActivatedForThematics);
    $: pickedUpload =
        picked?.variant.defaultPrefab.type === CUSTOM
            ? uploadOwnerView(picked.variant.defaultPrefab, viewer)
            : undefined;
    // Deleting an upload removes every copy of it, so its uploader may only while every copy is where they can edit.
    $: deleteBlocked =
        editingUpload !== undefined &&
        !!scene &&
        hasCopyHereOutsideViewerRights(picturesOf(editingUpload.id), scene.getGameMap(), viewer);

    let searchTerm = "";
    // The upload being changed. Its object is put down while the page is open, so the placing bar does not cover the
    // page's buttons.
    let editingUpload: EntityPrefab | undefined;
    let editingVariants = false;
    // "Your uploads" is open, and the picture being replaced there
    let managing = false;
    let replacing: EntityPrefab | undefined;
    // The last replaced picture, kept so it can be put back while the panel is open
    let undo: { id: string; bytes: Uint8Array; fileName: string } | undefined;
    let replaced = false;

    $: view = $editObjectsViewStore;
    $: variants = $variantsStore;
    $: picked = $editPickedVariantStore;
    $: settingsOpen = $mapEditorEntityModeStore === "EDIT" && $mapEditorSelectedEntityStore !== undefined;

    // When the object on the map is deselected (Esc, a tap elsewhere), the panel goes back to the picker.
    $: if (!settingsOpen && view === "settings") editObjectsViewStore.set("pick");

    // Adding or removing a picture of an upload rebuilds its object; the pick follows the rebuilt one, keeping its
    // colour and side when they still exist, so Turn and the colour dots in the placing bar see the new pictures.
    $: if (picked) {
        const fresh = variants.find((variant) => variant.id === picked.variant.id);
        if (fresh && fresh !== picked.variant) {
            const color = fresh.colors.includes(picked.color) ? picked.color : fresh.defaultPrefab.color;
            const current = $mapEditorSelectedEntityPrefabStore;
            const sides = fresh.getEntityPrefabsPositions(color);
            editPickedVariantStore.set({ variant: fresh, color });
            if (current && !sides.some((side) => side.id === current.id)) {
                mapEditorSelectedEntityPrefabStore.set(
                    sides.find((side) => side.direction === current.direction) ?? sides[0]
                );
            }
        }
    }

    function label(tag: string): string {
        if (tag === CUSTOM) return $LL.mapEditor.edit.objects.uploads();
        return tag.charAt(0).toUpperCase() + tag.slice(1);
    }

    function byTag(all: EntityVariant[]): { tag: string; items: EntityVariant[] }[] {
        const groups = new Map<string, EntityVariant[]>();
        for (const variant of all) {
            // Uploads show in the categories you gave them too, as they did in the old picker.
            // A prefab repeats a tag when the collection carries it too; one tile per section.
            for (const tag of new Set(variant.defaultPrefab.tags)) {
                const list = groups.get(tag) ?? [];
                list.push(variant);
                groups.set(tag, list);
            }
        }
        // Objects someone tagged "Custom" join Uploads, the section that tag is shown as, rather than repeat it.
        const taggedCustom = groups.get(CUSTOM) ?? [];
        groups.delete(CUSTOM);
        const sections = [...groups.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([tag, items]) => ({ tag, items }));
        const uploads = [
            ...new Set([...all.filter((variant) => variant.defaultPrefab.type === CUSTOM), ...taggedCustom]),
        ];
        if (uploads.length > 0) sections.push({ tag: CUSTOM, items: uploads });
        return sections;
    }

    function matches(variant: EntityVariant, term: string): boolean {
        const t = term.trim().toLowerCase();
        if (!t) return true;
        const prefab = variant.defaultPrefab;
        return prefab.name.toLowerCase().includes(t) || prefab.tags.join(",").toLowerCase().includes(t);
    }

    $: sections = byTag(variants);
    // Uploads this person may change. Their own show first; the rest stay under Uploads.
    $: manageable = variants.filter(
        (variant) => variant.defaultPrefab.type === CUSTOM && uploadOwnerView(variant.defaultPrefab, viewer).canManage
    );
    $: mine = manageable.filter((variant) => uploadOwnerView(variant.defaultPrefab, viewer).owner === "mine");
    $: browsed = sections
        .map((section) =>
            section.tag === CUSTOM
                ? { ...section, items: section.items.filter((variant) => !mine.includes(variant)) }
                : section
        )
        .filter((section) => section.items.length > 0);
    $: category = $selectCategoryStore;
    // An object placed turned or in another colour is kept by that side's id; it shows once, as the object.
    $: recent = [
        ...new Set(
            $editRecentObjectsStore
                .map((id) => variants.find((variant) => variant.id === id || variant.hasPrefab(id)))
                .filter((variant): variant is EntityVariant => variant !== undefined)
        ),
    ];
    $: searching = searchTerm.trim() !== "";
    $: searchResults = searching ? variants.filter((variant) => matches(variant, searchTerm)) : [];
    $: categoryOptions = [
        { value: "", label: $LL.mapEditor.edit.objects.allCategories() },
        ...sections.map((section) => ({
            value: section.tag,
            label: `${label(section.tag)} · ${section.items.length}`,
        })),
    ];
    $: categoryItems = category ? sections.find((section) => section.tag === category)?.items ?? [] : [];

    function pick(variant: EntityVariant) {
        const color = variant.defaultPrefab.color;
        const sides = variant.getEntityPrefabsPositions(color);
        const prefab: EntityPrefab = sides[0] ?? variant.defaultPrefab;
        editPickedVariantStore.set({ variant, color });
        mapEditorSelectedEntityStore.set(undefined);
        mapEditorEntityModeStore.set("ADD");
        mapEditorSelectedEntityPrefabStore.set(prefab);
        editingUpload = undefined;
        editingVariants = false;
        if ($mobileLayoutStore) mapEditorVisibilityStore.set(false);
    }

    function backFromSettings() {
        mapEditorSelectedEntityStore.set(undefined);
        mapEditorEntityModeStore.set("ADD");
        editObjectsViewStore.set("pick");
    }

    /** Every picture of an upload: its first one and the sides and colours added to it. */
    function picturesOf(id: string): string[] {
        const pictures = variants.find((variant) => variant.id === id)?.prefabs.map((prefab) => prefab.id) ?? [];
        return pictures.length > 0 ? pictures : [id];
    }

    function editUpload(prefab: EntityPrefab | undefined) {
        if (!prefab) return;
        editingUpload = prefab;
        mapEditorSelectedEntityPrefabStore.set(undefined);
    }

    function picturesFor(prefab: EntityPrefab, all: EntityVariant[]): EntityPrefab[] {
        const variant = all.find((each) => each.prefabs.some((picture) => picture.id === prefab.id));
        return variant ? variant.prefabs : [prefab];
    }

    function pictureReplaced(id: string, before: { bytes: Uint8Array; fileName: string } | undefined) {
        replacing = undefined;
        editingUpload = undefined;
        editPickedVariantStore.set(undefined);
        mapEditorSelectedEntityPrefabStore.set(undefined);
        undo = before ? { id, ...before } : undefined;
        replaced = true;
    }

    function putBack() {
        if (!undo) return;
        mapEditorReplaceCustomEntityPictureEventStore.set(replaceMessage(undo.id, undo.bytes, undo.fileName));
        undo = undefined;
        replaced = false;
    }

    function saveUploadChanges(customEntity: EntityPrefab) {
        // Name, category, blocking and depth belong to the whole object, so every picture gets them.
        for (const id of picturesOf(customEntity.id)) {
            mapEditorModifyCustomEntityEventStore.set({ ...customEntity, id });
        }
        editingUpload = undefined;
    }
    /** Where an upload is placed, for the box that confirms deleting it (#1690). */
    async function loadPlacedIn(id: string): Promise<PlacedIn[]> {
        const connection = scene?.connection;
        if (!connection) return [];
        const [rooms, knownRooms] = await Promise.all([
            connection.queryUploadCopies(id),
            // The names people see for the rooms elsewhere in the game. Without them the box falls back to the
            // room's folder name.
            connection.queryRoomsFromSameWorld().catch((e: unknown) => {
                console.error(e);
                return [];
            }),
        ]);
        return describePlacedIn(rooms, knownRooms, scene?.wamUrlFile);
    }

    function removeUpload(id: string) {
        // When the upload was all its category held, the panel goes back to all objects rather than an empty
        // category that no longer exists (#1636).
        const left = sections.find((section) => section.tag === category)?.items.filter((variant) => variant.id !== id);
        if (category && (left === undefined || left.length === 0)) selectCategoryStore.set(undefined);
        // The whole upload goes at once, with every copy of it in every room (#1690).
        mapEditorDeleteCustomEntityEventStore.set({
            id,
            wholeUpload: true,
            pictureIds: picturesOf(id),
        });
        editPickedVariantStore.set(undefined);
        mapEditorSelectedEntityPrefabStore.set(undefined);
        editingUpload = undefined;
    }

    // Someone in another room deleted the upload while its page is open: the panel goes back to Objects (#1690).
    $: if (variants.length > 0) {
        const uploadId = editingUpload?.id;
        if (
            uploadId !== undefined &&
            !variants.some((variant) => variant.prefabs.some((prefab) => prefab.id === uploadId))
        ) {
            replacing = undefined;
            editingUpload = undefined;
            editingVariants = false;
            editPickedVariantStore.set(undefined);
            mapEditorSelectedEntityPrefabStore.set(undefined);
        }
    }

    const unsubscribePrefab = mapEditorSelectedEntityPrefabStore.subscribe((prefab) => {
        if (!prefab) editPickedVariantStore.set(undefined);
    });
    onDestroy(() => {
        unsubscribePrefab();
    });
</script>

{#if view === "upload"}
    <UploadGuide on:done={() => editObjectsViewStore.set("pick")} />
{:else if view === "settings" && settingsOpen}
    <PanelHeader
        title={$mapEditorSelectedEntityStore?.getPrefab().name ?? ""}
        subtitle={$LL.mapEditor.edit.objects.settingsSubtitle()}
        onBack={backFromSettings}
        backLabel={$LL.mapEditor.edit.areas.back()}
    />
    <div class="em-scroll em-props" data-testid="object-settings-page">
        <EntityPropertiesEditor />
    </div>
{:else if editingVariants && picked?.variant.defaultPrefab.type === CUSTOM}
    <UploadVariants variantId={picked.variant.id} color={picked.color} on:done={() => (editingVariants = false)} />
{:else if replacing}
    {#key replacing.id}
        <ReplacePicture
            pictures={picturesFor(replacing, variants)}
            loadPlacedIn={() => (replacing ? loadPlacedIn(replacing.id) : Promise.resolve([]))}
            on:done={() => (replacing = undefined)}
            on:replaced={({ detail }) => pictureReplaced(detail.id, detail.before)}
        />
    {/key}
{:else if editingUpload}
    <!-- The same page the upload was made on, with its saved values (#1637). -->
    <UploadGuide
        editing={editingUpload}
        {deleteBlocked}
        loadPlacedIn={() => (editingUpload ? loadPlacedIn(editingUpload.id) : Promise.resolve([]))}
        on:done={() => (editingUpload = undefined)}
        on:remove={({ detail: { id } }) => removeUpload(id)}
        on:save={({ detail }) => saveUploadChanges(detail)}
        on:replace={() => (replacing = editingUpload)}
    />
{:else if managing}
    {#if replaced}
        <div class="em-undo" role="status">
            <span>{$LL.mapEditor.edit.uploads.replaced()}</span>
            {#if undo}<button type="button" class="em-link" data-testid="replace-undo" on:click={putBack}
                    >{$LL.mapEditor.edit.uploads.undo()}</button
                >{/if}
        </div>
    {/if}
    <UploadList
        uploads={manageable}
        {viewer}
        {canUpload}
        {loadPlacedIn}
        on:back={() => {
            managing = false;
            replaced = false;
        }}
        on:open={({ detail }) => {
            replaced = false;
            editUpload(detail.defaultPrefab);
        }}
        on:add={() => editObjectsViewStore.set("upload")}
    />
{:else}
    <PanelHeader
        title={$LL.mapEditor.edit.objects.title()}
        subtitle={$mobileLayoutStore
            ? $LL.mapEditor.edit.objects.subtitlePhone()
            : $LL.mapEditor.edit.objects.subtitleDesktop()}
        onBack={category ? () => selectCategoryStore.set(undefined) : undefined}
        backLabel={$LL.mapEditor.edit.areas.back()}
    />
    <label class="em-search">
        <IconSearch font-size="16" />
        <input
            type="search"
            bind:value={searchTerm}
            placeholder={$LL.mapEditor.edit.objects.search()}
            data-testid="objects-search"
        />
    </label>
    {#if replaced}
        <div class="em-undo" role="status">
            <span>{$LL.mapEditor.edit.uploads.replaced()}</span>
            {#if undo}<button type="button" class="em-link" on:click={putBack}
                    >{$LL.mapEditor.edit.uploads.undo()}</button
                >{/if}
        </div>
    {/if}
    {#if !searching}
        <div class="em-cat" data-testid="objects-category">
            <USelect
                label={$LL.mapEditor.edit.objects.allCategories()}
                value={$selectCategoryStore ?? ""}
                options={categoryOptions}
                onSelect={(tag) => selectCategoryStore.set(tag || undefined)}
            />
        </div>
    {/if}
    {#if pickedUpload && pickedUpload.owner !== "unknown"}
        <p class="em-owner" data-testid="upload-owner">
            {#if pickedUpload.owner === "mine"}
                {$LL.mapEditor.edit.objects.uploadedByYou()}
            {:else}
                {$LL.mapEditor.edit.objects.uploadedBy({
                    name: pickedUpload.ownerName,
                })}{#if !pickedUpload.canManage}<span
                        >{$LL.mapEditor.edit.objects.onlyUploaderAndEditors({ name: pickedUpload.ownerName })}</span
                    >{/if}
            {/if}
        </p>
    {/if}
    {#if pickedUpload?.canManage}
        <div class="em-links">
            <button
                type="button"
                class="em-link"
                data-testid="editEntity"
                on:click={() => editUpload(picked?.variant.defaultPrefab)}
            >
                <IconPencil font-size="14" />{$LL.mapEditor.edit.objects.editUpload()}
            </button>
            <button
                type="button"
                class="em-link"
                data-testid="uploadVariants"
                on:click={() => (editingVariants = true)}
            >
                <IconRefresh font-size="14" />{$LL.mapEditor.edit.objects.sidesAndColours()}
            </button>
        </div>
    {/if}
    <div class="em-scroll em-sections">
        {#if searching}
            {#if searchResults.length === 0}
                <p class="em-empty">{$LL.mapEditor.edit.objects.none()}</p>
            {:else}
                <div class="em-grid">
                    {#each searchResults as variant (variant.id)}
                        <ObjectTile {variant} active={picked?.variant.id === variant.id} onPick={pick} />
                    {/each}
                </div>
            {/if}
        {:else if category}
            <div class="em-grid">
                {#each categoryItems as variant (variant.id)}
                    <ObjectTile {variant} active={picked?.variant.id === variant.id} onPick={pick} />
                {/each}
            </div>
        {:else}
            {#if recent.length > 0}
                <div class="em-sech"><span>{$LL.mapEditor.edit.objects.recentlyUsed()}</span></div>
                <div class="em-grid">
                    {#each recent as variant (variant.id)}
                        <ObjectTile {variant} active={picked?.variant.id === variant.id} onPick={pick} />
                    {/each}
                </div>
            {/if}
            {#if manageable.length > 0}
                <div class="em-sech">
                    <span>{$LL.mapEditor.edit.uploads.title()}</span>
                    <b>{mine.length}</b>
                    <button
                        type="button"
                        class="em-manage"
                        data-testid="manage-uploads"
                        on:click={() => (managing = true)}>{$LL.mapEditor.edit.uploads.manage()}</button
                    >
                </div>
                <div class="em-grid">
                    {#each mine.slice(0, PREVIEW_COUNT) as variant (variant.id)}
                        <ObjectTile {variant} active={picked?.variant.id === variant.id} onPick={pick} />
                    {/each}
                </div>
            {/if}
            {#each browsed as section (section.tag)}
                <div class="em-sech">
                    <span>{label(section.tag)}</span>
                    <b>{section.items.length}</b>
                    {#if section.items.length > PREVIEW_COUNT}
                        <button type="button" class="em-all" on:click={() => selectCategoryStore.set(section.tag)}
                            >{$LL.mapEditor.edit.objects.all()}</button
                        >
                    {/if}
                </div>
                <div class="em-grid">
                    {#each section.items.slice(0, PREVIEW_COUNT) as variant (variant.id)}
                        <ObjectTile {variant} active={picked?.variant.id === variant.id} onPick={pick} />
                    {/each}
                </div>
            {/each}
        {/if}
    </div>
    {#if canUpload}
        <button
            type="button"
            class="em-upload-btn"
            data-testid="objects-add-your-own"
            on:click={() => editObjectsViewStore.set("upload")}
        >
            <IconCloudUpload font-size="16" />{$LL.mapEditor.edit.objects.addYourOwn()}
        </button>
    {/if}
{/if}

<style>
    .em-search {
        display: flex;
        align-items: center;
        gap: 8px;
        flex: none;
        height: 40px;
        padding: 0 14px;
        border-radius: 999px;
        background: rgba(0, 0, 0, 0.25);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.18);
        color: rgba(244, 242, 250, 0.5);
    }
    .em-search input {
        flex: 1;
        min-width: 0;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 14px;
        color: #fff;
        outline: none;
    }
    /* Tailwind's forms styles ring a focused field in blue with a box-shadow: the pill shows the focus instead. */
    .em-search input:focus {
        box-shadow: none;
    }
    .em-search:focus-within {
        box-shadow: inset 0 0 0 1px rgba(196, 181, 253, 0.7);
    }
    .em-search input::placeholder {
        color: rgba(244, 242, 250, 0.45);
    }
    .em-cat {
        flex: none;
    }
    .em-owner {
        flex: none;
        margin: 0 16px 4px;
        font-size: 13px;
        color: rgba(255, 255, 255, 0.72);
    }
    .em-owner span {
        color: rgba(255, 255, 255, 0.5);
    }
    .em-links {
        display: flex;
        flex-wrap: wrap;
        gap: 2px 16px;
        flex: none;
    }
    .em-link {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        align-self: flex-start;
        margin: 0;
        padding: 4px 0;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 13px;
        color: #c4b5fd;
        cursor: pointer;
    }
    .em-scroll {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        overflow-x: hidden;
        scrollbar-width: thin;
    }
    .em-sections {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding-right: 2px;
    }
    .em-sech {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-top: 6px;
        font-size: 12px;
        font-weight: 600;
        letter-spacing: 0.1em;
        text-transform: uppercase;
        color: #a78bfa;
    }
    .em-sech b {
        font-weight: 600;
        color: #f5c451;
    }
    .em-all {
        margin: 0 0 0 auto;
        padding: 0;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 13px;
        font-weight: 500;
        letter-spacing: 0;
        text-transform: none;
        color: rgba(244, 242, 250, 0.64);
        cursor: pointer;
    }
    .em-manage {
        margin: 0;
        margin-inline-start: auto;
        padding: 4px 14px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        font: inherit;
        font-size: 13px;
        font-weight: 600;
        letter-spacing: 0;
        text-transform: none;
        color: #fff;
        cursor: pointer;
    }
    .em-undo {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex: none;
        font-size: 13px;
        color: #86efac;
    }
    .em-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(68px, 1fr));
        gap: 8px 6px;
    }
    .em-empty {
        margin: 12px 0;
        font-size: 13px;
        color: rgba(244, 242, 250, 0.64);
    }
    .em-props {
        /* Today's settings form, on the panel's ink: no boxes of its own. */
        padding-right: 2px;
    }
    .em-upload-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        flex: none;
        height: 40px;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        color: #fff;
        cursor: pointer;
    }
    @media (hover: hover) {
        .em-upload-btn:hover {
            background: rgba(255, 255, 255, 0.14);
        }
    }
</style>
