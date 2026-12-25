<script lang="ts">
    import { onMount, tick } from "svelte";
    import type { CompanionTexture } from "@workadventure/messages";
    import LL from "../../../../i18n/i18n-svelte";
    import { analyticsClient } from "../../../Administration/AnalyticsClient";
    import { chatSheetLayoutStore } from "../../../Chat/ChatSheetStore";
    import { connectionManager } from "../../../Connection/ConnectionManager";
    import type { SaveResult } from "../../../Connection/ConnectionManager";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import { areCharacterTexturesValid, isUserNameValid } from "../../../Connection/LocalUserUtils";
    import { ENABLE_OPENID, MAX_USERNAME_LENGTH } from "../../../Enum/EnvironmentVariable";
    import { anyOther, canBeWorn, quickAvatars, withWorn } from "../../../Home/FirstLooks";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import { rememberOpenedUniverse } from "../../../Home/HomeStart";
    import { companionNameStore, readCompanions } from "../../../Home/Looks";
    import { tileKeys } from "../../../Home/tileKeys";
    import type { Game } from "../../../Phaser/Game/Game";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import type { LoginScene } from "../../../Phaser/Login/LoginScene";
    import { LoginSceneName } from "../../../Phaser/Login/LoginScene";
    import { windowSize } from "../../../Stores/CoWebsiteStore";
    import { raceTimeout } from "../../../Utils/PromiseUtils";
    import JoinLegal from "../../Join/JoinLegal.svelte";
    import SheetSprite from "../../Join/SheetSprite.svelte";
    import WokaImage from "../../Woka/WokaImage.svelte";
    import { fetchWokaData, getWokaTextureUrl, texturesByPart } from "../../Woka/WokaData";
    import type { WokaData } from "../../Woka/WokaTypes";
    import poweredByImage from "../../images/Powered_By_WorkAdventure_Big.png";
    import HomeSheet from "../HomeSheet.svelte";
    import YouInRoom from "../YouInRoom.svelte";
    import FirstFrame from "./FirstFrame.svelte";
    import { IconShuffle, IconX } from "@wa-icons";

    /** The first page: a name, an avatar and who comes along, seen where you are about to stand. */
    export let game: Game;

    const loginScene = game.scene.getScene(LoginSceneName) as LoginScene;
    const room = gameManager.currentStartedRoom;
    const roomName = room.roomName?.trim();
    const chatsNext = gameManager.opensOnChats;
    const guest = !localUserStore.isLogged();
    const QUICK_COMPANIONS = 6;
    /** How long Next waits for avatars that are still on their way, before the page with all of them takes over. */
    const AVATARS_WAIT_MS = 10_000;

    let name = gameManager.getPlayerName() ?? "";
    let catalog: WokaData | null = null;
    let row: string[][] = [];
    let worn: string[] = [];
    let companions: CompanionTexture[] | undefined;
    let companion: CompanionTexture | null = null;
    let failed = false;
    let reading: Promise<void> = Promise.resolve();
    let busy = false;
    let problem = "";
    let field: HTMLInputElement;

    $: words = $LL.home.first;
    $: looks = $LL.home.looks;
    $: phone = $chatSheetLayoutStore;
    $: low = $windowSize.height < 600;
    $: size = phone ? (low ? 64 : 96) : low ? 96 : 128;
    $: pictureHeight = Math.max(low ? 140 : 170, $windowSize.height - 520);
    $: feet = phone ? (low ? 30 : Math.round(pictureHeight * 0.3)) : low ? 90 : 230;
    $: ready = isUserNameValid(name.trim()) && !busy;
    $: avatars = catalog ? withWorn(row, worn) : [];
    $: total = (catalog?.woka?.collections ?? []).reduce((sum, { textures }) => sum + textures.length, 0);
    $: along = shownCompanions(companions ?? [], companion);

    onMount(() => {
        // On a phone the keyboard would cover the avatars, and an iPhone does not open it for a page anyway.
        if (!phone) field.focus({ preventScroll: true });
        readAvatars();
        // What was picked on a page over this one (See all).
        return homeSheetStore.subscribe((view) => {
            if (view === undefined && catalog) readYours();
        });
    });

    function readAvatars() {
        failed = false;
        reading = read().catch((error: unknown) => {
            console.warn("Could not read the avatars", error);
            failed = true;
        });
    }

    async function read() {
        catalog = await fetchWokaData();
        row = quickAvatars(catalog);
        const yours = [gameManager.getCharacterTextureIds(), localUserStore.getCharacterTextures()].find(
            (ids) => ids && catalog && canBeWorn(ids, catalog)
        );
        wear(yours ?? row[0] ?? []);
        companions = (await readCompanions()).flatMap(({ textures }) => textures);
        // Someone who had an avatar chose who comes along, or chose nobody.
        if (yours) readYours();
        else bring(anyOther(companions, null) ?? null);
    }

    function readYours() {
        worn = gameManager.getCharacterTextureIds() ?? worn;
        companion = companions?.find(({ id }) => id === gameManager.getCompanionTextureId()) ?? null;
    }

    function wear(avatar: string[]) {
        worn = avatar;
        problem = "";
        if (areCharacterTexturesValid(avatar)) gameManager.setCharacterTextureIds(avatar);
    }

    function bring(one: CompanionTexture | null) {
        companion = one;
        problem = "";
        // The page with all of them opens on this one.
        localUserStore.setCompanionTextureId(one?.id ?? null);
        gameManager.setCompanionTextureId(one?.id ?? null);
    }

    function surprise() {
        const all = (catalog?.woka?.collections[0]?.textures ?? []).map(({ id }) => id);
        const other = anyOther(all, worn[0]);
        if (other) wear([other]);
        if (companions) bring(anyOther(companions, companion) ?? null);
    }

    /** What was picked by chance, or on a page over this one, is in sight in its row. */
    function inSight(row: HTMLElement, picked: unknown) {
        const show = () => {
            const tile = row.querySelector<HTMLElement>('[aria-checked="true"]');
            if (!tile) return;
            const [tileBox, rowBox] = [tile.getBoundingClientRect(), row.getBoundingClientRect()];
            const past = Math.max(tileBox.right - rowBox.right + 16, 0) + Math.min(tileBox.left - rowBox.left - 16, 0);
            row.scrollBy({ left: past, behavior: "smooth" });
        };
        const later = () => void tick().then(show);
        later();
        return { update: later };
    }

    function shownCompanions(all: CompanionTexture[], picked: CompanionTexture | null): CompanionTexture[] {
        const few = all.slice(0, QUICK_COMPANIONS);
        return picked && !few.includes(picked) ? [picked, ...few.slice(1)] : few;
    }

    function said(result: SaveResult, notAllowed: string): boolean {
        if (result === "saved") return true;
        problem = result === "notAllowed" ? notAllowed : looks.notSaved();
        return false;
    }

    function signIn() {
        if (connectionManager.returningToRoom) rememberOpenedUniverse();
        connectionManager.goToSignIn();
    }

    async function go() {
        if (!ready) return;
        busy = true;
        problem = "";
        try {
            // Someone who types fast presses Next before the avatars are there.
            await raceTimeout(reading, AVATARS_WAIT_MS).catch(() => undefined);
            // When the avatars did not load, the page with all of them comes next, as it can try again.
            if (areCharacterTexturesValid(worn)) {
                analyticsClient.validationWoka("SelectWoka");
                if (!said(await connectionManager.saveTextures(worn), looks.notHere())) return;
                if (companions) {
                    if (companion) analyticsClient.selectCompanion();
                    const result = await connectionManager.saveCompanionTexture(companion?.id ?? null);
                    if (!said(result, looks.companionNotHere())) return;
                }
                gameManager.looksArePicked();
            }
            await loginScene.login(name.trim());
        } catch (error) {
            console.error("Could not go on from the first page", error);
            problem = looks.notSaved();
        } finally {
            busy = false;
        }
    }
</script>

<FirstFrame>
    <HomeSheet label={words.heading()} page size="lg" ownTop onBack={() => undefined}>
        <form class="body" class:phone autocomplete="off" on:submit|preventDefault={go}>
            <div class="picture" style={phone ? `height: ${pictureHeight}px` : ""}>
                <YouInRoom
                    room={{ url: room.href, name: roomName ?? "" }}
                    {size}
                    {feet}
                    companion={companion ? getWokaTextureUrl(companion.url) : undefined}
                    fade={phone}
                >
                    {#if catalog}
                        <WokaImage
                            selectedTextures={texturesByPart(worn, catalog)}
                            wokaData={catalog}
                            getTextureUrl={getWokaTextureUrl}
                            canvasSize={size}
                        />
                    {:else}
                        <span class="nobody-yet" style="width: {size}px; height: {size}px" />
                    {/if}
                </YouInRoom>
                <div class="over">
                    {#if roomName && !chatsNext}
                        <span class="where">{roomName}</span>
                    {/if}
                </div>
                <button
                    type="button"
                    class="uh-ib surprise"
                    aria-label={looks.surpriseMe()}
                    title={looks.surpriseMe()}
                    data-testid="firstSurprise"
                    on:click={surprise}
                >
                    <IconShuffle font-size="20" />
                </button>
            </div>
            <div class="choices">
                <div class="uh-scroll">
                    <h2 class="uh-h heading">{words.heading()}</h2>
                    <label class="uh-fld">
                        <input
                            type="text"
                            name="display-name"
                            autocomplete="off"
                            data-1p-ignore
                            data-lpignore="true"
                            data-bwignore
                            data-form-type="other"
                            enterkeyhint="go"
                            maxlength={MAX_USERNAME_LENGTH}
                            aria-label={looks.yourName()}
                            placeholder={looks.yourName()}
                            data-testid="loginSceneNameInput"
                            bind:value={name}
                            bind:this={field}
                        />
                        <span class="uh-mut name-count" aria-hidden="true">{name.length}/{MAX_USERNAME_LENGTH}</span>
                    </label>
                    <div class="uh-sh">
                        <h3>{looks.yourAvatar()}</h3>
                        {#if total > 0}
                            <button
                                type="button"
                                data-testid="firstAvatars"
                                on:click={() => homeSheetStore.open({ kind: "avatar" })}
                                >{words.seeAll({ count: total })}</button
                            >
                        {/if}
                    </div>
                    {#if failed}
                        <div class="again" role="status">
                            <span class="uh-grow">{looks.notLoaded()}</span>
                            <button type="button" class="uh-sec s" data-testid="firstRetry" on:click={readAvatars}
                                >{looks.tryAgain()}</button
                            >
                        </div>
                    {/if}
                    <div
                        class="strip"
                        class:none={failed && !catalog}
                        role="radiogroup"
                        aria-label={looks.yourAvatar()}
                        use:tileKeys
                        use:inSight={[avatars, worn]}
                    >
                        {#each avatars as avatar (avatar.join())}
                            <button
                                type="button"
                                role="radio"
                                class="uh-tilebox"
                                aria-checked={avatar.join() === worn.join()}
                                aria-label={looks.yourAvatar()}
                                data-testid="firstAvatar"
                                on:click={() => wear(avatar)}
                            >
                                {#if catalog}
                                    <WokaImage
                                        selectedTextures={texturesByPart(avatar, catalog)}
                                        wokaData={catalog}
                                        getTextureUrl={getWokaTextureUrl}
                                        canvasSize={51}
                                    />
                                {/if}
                            </button>
                        {:else}
                            {#each Array(7) as _, tile (tile)}<span class="uh-sk tile" />{/each}
                        {/each}
                    </div>
                    {#if companions ? companions.length > 0 : !failed}
                        <div class="uh-sh">
                            <h3>{words.comesAlong()}</h3>
                            {#if companions}
                                <button
                                    type="button"
                                    data-testid="firstCompanions"
                                    on:click={() => homeSheetStore.open({ kind: "companion" })}
                                    >{$LL.home.discover.seeAll()}</button
                                >
                            {/if}
                        </div>
                        <div
                            class="strip"
                            role="radiogroup"
                            aria-label={words.comesAlong()}
                            use:tileKeys
                            use:inSight={[along, companion]}
                        >
                            {#if companions}
                                <button
                                    type="button"
                                    role="radio"
                                    class="uh-tilebox"
                                    aria-checked={companion === null}
                                    aria-label={looks.none()}
                                    on:click={() => bring(null)}
                                >
                                    <IconX font-size="20" />
                                </button>
                            {/if}
                            {#each along as one (one.id)}
                                <button
                                    type="button"
                                    role="radio"
                                    class="uh-tilebox"
                                    aria-checked={companion?.id === one.id}
                                    aria-label={$companionNameStore(one)}
                                    data-testid="firstCompanion"
                                    on:click={() => bring(one)}
                                >
                                    <SheetSprite url={getWokaTextureUrl(one.url)} size={48} />
                                </button>
                            {:else}
                                {#each Array(6) as _, tile (tile)}<span class="uh-sk tile" />{/each}
                            {/each}
                        </div>
                    {/if}
                </div>
                <div class="uh-foot">
                    {#if problem}<p class="uh-bad" role="alert">{problem}</p>{/if}
                    <button
                        type="submit"
                        class="uh-cta loginSceneFormSubmit"
                        disabled={!ready}
                        aria-busy={busy}
                        data-testid="firstNext"
                    >
                        {#if busy}<span class="uh-spin" />{/if}{chatsNext ? words.start() : words.next()}
                    </button>
                    <div class="fine">
                        <JoinLegal />
                        {#if guest && ENABLE_OPENID}
                            <p>
                                {words.haveAccount()}
                                <button type="button" data-testid="firstSignIn" on:click={signIn}
                                    >{words.signIn()}</button
                                >
                            </p>
                        {/if}
                        {#if room.loginSceneLogo && room.showPoweredBy !== false}
                            <img src={poweredByImage} alt="Powered by WorkAdventure" draggable="false" />
                        {/if}
                    </div>
                </div>
            </div>
        </form>
    </HomeSheet>
</FirstFrame>

<style>
    .body {
        display: grid;
        flex: 1;
        grid-template-columns: 440px minmax(0, 1fr);
        min-height: 0;
        margin: 0;
    }
    .body.phone {
        display: flex;
        flex-direction: column;
    }
    .picture {
        position: relative;
        flex: none;
        min-height: 0;
    }
    /* Up to the very edge, behind the clock of a phone. */
    .phone .picture {
        margin-top: calc(-1 * env(safe-area-inset-top, 0px));
    }
    .over {
        position: absolute;
        inset: calc(10px + env(safe-area-inset-top, 0px)) 12px auto;
        z-index: 2;
        display: flex;
    }
    .body:not(.phone) .over {
        inset: 16px 16px auto;
    }
    .where {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        min-height: 44px;
        padding: 0 16px;
        overflow: hidden;
        border-radius: 22px;
        background: linear-gradient(160deg, #1f1c2f, #14121e);
        box-shadow: 0 0 0 1px var(--uh-edge);
        font-size: 15px;
        font-weight: 600;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .picture .surprise {
        position: absolute;
        bottom: 14px;
        z-index: 2;
        inset-inline-end: 14px;
        width: 44px;
        height: 44px;
        border-radius: 22px;
        background: linear-gradient(160deg, #1f1c2f, #14121e);
        box-shadow: 0 0 0 1px var(--uh-edge);
    }
    .picture .surprise:hover {
        background: linear-gradient(160deg, #2b2740, #1f1c2f);
    }
    .nobody-yet {
        display: block;
    }
    .choices {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-width: 0;
        min-height: 0;
    }
    .body:not(.phone) .choices {
        padding: 8px 4px 0;
    }
    .choices .heading {
        margin: 6px 16px 14px;
        font-size: clamp(20px, 6.3vw, 24px);
        white-space: normal;
    }
    .uh-fld {
        margin: 0 16px 10px;
    }
    .name-count {
        flex: none;
        font-size: 13px;
    }
    .strip {
        display: flex;
        gap: 8px;
        padding: 2px 16px 10px;
        overflow-x: auto;
        scrollbar-width: none;
    }
    .strip :global(.uh-tilebox),
    .tile {
        flex: none;
        width: 58px;
        height: 58px;
        border-radius: 18px;
    }
    .strip.none {
        display: none;
    }
    .again {
        display: flex;
        align-items: center;
        gap: 12px;
        margin: 4px 16px 10px;
        color: var(--uh-mut);
        font-size: 14px;
    }
    .uh-foot p {
        text-align: center;
    }
    .fine {
        display: grid;
        justify-items: center;
        gap: 2px;
        color: var(--uh-mut);
        font-size: 13px;
        line-height: 1.45;
        text-align: center;
    }
    .fine p {
        margin: 0;
    }
    .fine button {
        color: #c4b5fd;
        font-weight: 600;
    }
    .fine img {
        height: 36px;
    }
    /* A small phone: everything there is to pick, at once. */
    @media (max-height: 600px) {
        .phone .over {
            inset: 8px 8px auto;
        }
        .phone .where {
            min-height: 34px;
            padding: 0 12px;
            font-size: 14px;
        }
        .choices .heading {
            margin: 0 16px 8px;
        }
        .uh-fld {
            margin-bottom: 0;
        }
        .choices .uh-sh {
            margin: 8px 16px 2px;
        }
        .strip {
            padding-bottom: 2px;
        }
        .choices .uh-foot {
            gap: 6px;
            padding-block: 8px;
        }
    }
    @media (max-height: 500px) {
        .body:not(.phone) {
            grid-template-columns: 300px minmax(0, 1fr);
        }
        .choices .heading {
            margin: 2px 16px 6px;
            font-size: 19px;
        }
        .uh-fld {
            height: 44px;
            margin-bottom: 0;
        }
        .choices .uh-sh {
            margin: 6px 16px 2px;
        }
        .strip {
            padding-bottom: 0;
        }
        .strip :global(.uh-tilebox),
        .tile {
            width: 48px;
            height: 48px;
        }
        .choices .uh-foot {
            gap: 4px;
            padding-block: 6px;
        }
        .choices .uh-cta {
            min-height: 44px;
        }
    }
</style>
