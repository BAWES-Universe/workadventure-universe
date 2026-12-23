<script lang="ts">
    import { onDestroy, onMount, tick } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import {
        DISCOVERY_DEADLINE_MS,
        NO_DISCOVERY,
        destinationOf,
        looksLikeLink,
        isNotSecure,
        listedGuess,
        newAppBody,
        newRequestKey,
        oauthFieldsDone,
        parseDiscovery,
        parseNewAppId,
        parseThings,
        reservedHeader,
        signsInByItself,
        type Discovery,
        type HeaderRow,
        type NewApp,
        type OAuthFields,
        type SentAs,
        type SignIn,
    } from "./AddApp";
    import { findAndRemove, removeApp, settledCleanups } from "./AppCleanup";
    import { refusalWords } from "./AppWords";
    import AppSheet from "./AppSheet.svelte";
    import { loadMyApps } from "./AppsStore";
    import { signInInPopup } from "./Reconnect";
    import {
        IconChevronDown,
        IconChevronRight,
        IconCircleCheck,
        IconKey,
        IconLoader2,
        IconLock,
        IconWorld,
    } from "@wa-icons";

    /**
     * "Add your own app" (game #2001, mock Part 13): paste the app's link and Universe checks how it signs in. When the check
     * finds the app's own sign-in page, one button opens it. When it finds nothing the sheet asks "How does it sign in?" and
     * the person picks the sign-in page, a key or token, or no sign-in. Once it is connected it says what the app can do, and
     * "Done" opens the app's page to choose which Bricks use it.
     *
     * A key typed here goes straight to Orbit, which keeps it locked; it is never sent through a chat, and no Brick sees it.
     * The sheet is the place a later "Add a key" for a service with no link of its own plugs into.
     */
    export let onClose: () => void;
    /** The app is connected and the person chose Done: open its page */
    export let onDone: (appId: string) => void;
    /** The address typed is the website of an App that is already in the list: "open Buffer" goes to its page */
    export let onOpenListed: ((app: { key: string; name: string }) => void) | undefined = undefined;

    type Phase = "empty" | "checking" | "found" | "pick" | "connected";
    type Trouble = "" | "failed" | "unsure" | "stopped" | "blocked" | "reserved" | "refused";

    $: text = $LL.chat.brick.apps.addOwn;
    let phase: Phase = "empty";
    let link = "";
    let name = "";
    let nameTouched = false;
    let discovery: Discovery = NO_DISCOVERY;
    let signIn: SignIn = "oauth";
    let sentAs: SentAs = "bearer";
    let key = "";
    let oauth: OAuthFields = { authorizeUrl: "", tokenUrl: "", clientId: "", clientSecret: "", scopes: "" };
    let headers: HeaderRow[] = [];
    let headersOpen = false;
    /** Orbit's own plain words for why an address or an App was refused, shown as they are */
    let orbitWords = "";
    /** An App of the list that the address typed belongs to, found when an add was refused */
    let listed: { key: string; name: string } | undefined;
    let nextHeaderId = 0;
    /** Where the last link went: a key or header typed for one app is not sent to another */
    let destination = "";
    let busy = false;
    let trouble: Trouble = "";
    let reserved = "";
    /** The app Orbit made for this sheet, kept so that a second tap on the sign-in button does not make a second one */
    let createdId: string | undefined;
    /** What that app was made from: if the person changes any of it before trying again, the old app is replaced */
    let createdFrom = "";
    /**
     * The key Orbit uses to tell that a try is a repeat of an earlier one, and what it was made for. Every try at the same app
     * carries the same key, so a try that timed out and then went through is answered with that app, never made a second time.
     */
    let requestKey = "";
    let keyFrom = "";
    /**
     * A try whose answer never came (the 20 s wait ran out, the connection dropped, Orbit failed): Orbit may have made the app
     * all the same, and the sheet holds no id for it. Kept so that it is found, with the same key, and taken away before the
     * person's changed form makes another app, or when the sheet goes away.
     */
    let uncertain: NewApp[] = [];
    /** The sheet was closed: an app that is still being made is taken away again when Orbit answers */
    let closed = false;
    /** The open sign-in window's way to be closed when the sheet goes away */
    let signInAbort: AbortController | undefined;
    /** The app is connected: from here on closing the sheet keeps it, even while the list of what it can do is still loading */
    let signedIn = false;
    let things: string[] | undefined;
    let linkInput: HTMLInputElement | undefined;

    let checkId = 0;
    let checkAbort: AbortController | undefined;
    let checkTimer: ReturnType<typeof setTimeout> | undefined;

    $: linkOk = looksLikeLink(link);
    /** The not-secure address the person said to use anyway: only that exact one */
    let usedAnyway = "";
    $: notSecure = linkOk && isNotSecure(link);
    $: askFirst = notSecure && usedAnyway !== link.trim();
    // An https link can still name a sign-in that is not: asked about too, for those exact addresses, unless the link itself already was
    let usedSignInAnyway = "";
    $: signInNotSecure =
        (phase === "found" || (phase === "pick" && signIn === "oauth")) &&
        (isNotSecure(oauth.authorizeUrl) || isNotSecure(oauth.tokenUrl));
    $: signInAddresses = `${oauth.authorizeUrl.trim()} ${oauth.tokenUrl.trim()}`;
    $: askSignInFirst = signInNotSecure && !(notSecure && !askFirst) && usedSignInAnyway !== signInAddresses;
    $: who = discovery.signsInWith ?? discovery.name ?? name;
    $: oauthDone = oauthFieldsDone(oauth, discovery.registration);
    $: canAdd = signIn === "key" ? key.trim() !== "" : signIn === "none";

    onMount(() => {
        // The sheet moves focus to itself first; the link field is where the person types
        void tick().then(() => linkInput?.focus());
    });

    onDestroy(() => {
        // The sheet can go away without its own close (signed out, the page changed): same clean-up as close
        closed = true;
        if (checkTimer) clearTimeout(checkTimer);
        checkAbort?.abort();
        signInAbort?.abort();
        dropUnfinished();
        void settleUncertain();
    });

    function forgetCheck() {
        if (checkTimer) clearTimeout(checkTimer);
        checkTimer = undefined;
        checkAbort?.abort();
        checkAbort = undefined;
        checkId++;
    }

    /** An app made for this sheet that never got signed in is taken away again: nothing half-made stays in Apps */
    function dropUnfinished() {
        const id = createdId;
        createdId = undefined;
        createdFrom = "";
        if (!id) return;
        // The next app is a new one for Orbit too (the key of an app being taken away would still answer with it)
        keyFrom = "";
        if (signedIn || phase === "connected") return;
        // The clean-up outlives the sheet and tries again until Orbit says the app is gone (or was never there)
        void removeApp(id);
    }

    /**
     * Finds the app each unanswered try may have made, by trying again with its own key (Orbit answers that with the app it
     * made, or makes it now), and takes it away. The work is done by the clean-up that outlives the sheet; this ends when its
     * first attempts have, so an app that replaces the old ones is never made before they have been looked for.
     */
    async function settleUncertain(): Promise<void> {
        const pending = uncertain;
        uncertain = [];
        if (pending.length > 0) {
            // Those keys are about to be freed (their apps taken away): a form that goes back to the same content makes a new app with a new key
            keyFrom = "";
            for (const body of pending) void findAndRemove(body);
        }
        await settledCleanups();
    }

    /** A key, how it is sent, and extra headers belong to the app they were typed for */
    function forgetSecrets() {
        key = "";
        sentAs = "bearer";
        headers = [];
        headersOpen = false;
    }

    function onLinkInput(event: Event) {
        forgetCheck();
        dropUnfinished();
        void settleUncertain();
        discovery = NO_DISCOVERY;
        phase = "empty";
        trouble = "";
        orbitWords = "";
        listed = undefined;
        // A name the sheet took from the last address is that address's: only a name the person typed stays
        if (!nameTouched) name = "";
        // `linkOk` is only brought up to date after this handler, so the link itself is looked at
        if (!looksLikeLink(link)) return;
        // Another app (a link to another place): what was typed for the first one is not sent to it. The same place again keeps it.
        const goesTo = destinationOf(link);
        if (destination !== "" && goesTo !== destination) forgetSecrets();
        destination = goesTo;
        // A pasted link is checked at once; a typed one when the person stops for a moment
        const pasted = (event as InputEvent).inputType === "insertFromPaste";
        checkTimer = setTimeout(() => void check(), pasted ? 0 : 600);
    }

    async function check() {
        if (!looksLikeLink(link)) return;
        // Nothing is sent to an address that is not secure until the person has said so
        if (isNotSecure(link) && usedAnyway !== link.trim()) return;
        forgetCheck();
        const mine = checkId;
        const controller = new AbortController();
        checkAbort = controller;
        const signal = controller.signal;
        phase = "checking";
        // A new check starts clean: what the last one refused is not shown beside what this one finds
        trouble = "";
        orbitWords = "";
        listed = undefined;
        let answer: unknown;
        // An app that never answers is "the app didn't say" too: the sheet does not wait for it for ever
        let deadline: ReturnType<typeof setTimeout> | undefined;
        const tooLate = new Promise<never>((_resolve, reject) => {
            deadline = setTimeout(() => {
                controller.abort();
                reject(new Error("The app did not answer in time"));
            }, DISCOVERY_DEADLINE_MS);
        });
        try {
            answer = await Promise.race([
                botApiService.discoverMcpOAuthEndpoints(
                    link.trim(),
                    `${window.location.origin}/api/oauth/mcp-callback`,
                    signal
                ),
                tooLate,
            ]);
        } catch (error) {
            // An app that can't be reached, or an answer that is not understood, is "the app didn't say"
            if (!signal.aborted || mine === checkId) console.warn("Could not check how the app signs in", error);
            answer = undefined;
            // Orbit says an address cannot be used (not a public address, not an address at all): in its words, on the first screen
            const words = (error as { status?: number } | null)?.status === 400 ? plainWords(error) : "";
            if (words && mine === checkId) {
                clearTimeout(deadline);
                orbitWords = words;
                trouble = "refused";
                phase = "empty";
                void findListed();
                return;
            }
        } finally {
            clearTimeout(deadline);
        }
        if (mine !== checkId) return;
        discovery = parseDiscovery(answer);
        if (!nameTouched) name = discovery.name ?? "";
        oauth = {
            authorizeUrl: discovery.authorizeUrl,
            tokenUrl: discovery.tokenUrl,
            clientId: discovery.clientId,
            clientSecret: discovery.clientSecret,
            scopes: discovery.scopes,
            revocationUrl: discovery.revocationUrl,
        };
        signIn = "oauth";
        phase = signsInByItself(discovery) ? "found" : "pick";
        // The addresses the sign-in needs are under Advanced settings: open when the App did not say them
        if (phase === "pick" && !oauthFieldsDone(oauth, discovery.registration)) headersOpen = true;
    }

    function useAnyway() {
        usedAnyway = link.trim();
        void check();
    }

    /** Orbit's words for a refusal, when it gave some: never its generic "Invalid input data", never a long page of text */
    function plainWords(error: unknown): string {
        const words = refusalWords(error, "");
        return words === "Invalid input data" ? "" : words;
    }

    /** The App of the list whose website this address is, so a refused address can point to it */
    async function findListed() {
        const guess = listedGuess(link);
        listed = undefined;
        if (!guess) return;
        const mine = checkId;
        try {
            const page = (await botApiService.getAppDirectory({ q: guess, limit: 5 })) as {
                apps?: { key?: unknown; name?: unknown }[];
            };
            const found = (page.apps ?? []).find(
                (one) =>
                    typeof one.key === "string" &&
                    typeof one.name === "string" &&
                    (one.key.toLowerCase() === guess || one.name.toLowerCase() === guess)
            );
            if (found && mine === checkId && !closed) listed = { key: found.key as string, name: found.name as string };
        } catch (error) {
            console.warn("Could not look the address up in the Apps list", error);
        }
    }

    /** Back from "How does this MCP server sign in?" to the address and name */
    function goBack() {
        // An App being made is not abandoned from here: Back waits until Orbit has answered
        if (busy) return;
        forgetCheck();
        dropUnfinished();
        void settleUncertain();
        discovery = NO_DISCOVERY;
        phase = "empty";
        trouble = "";
        orbitWords = "";
    }

    function onNameInput() {
        nameTouched = true;
    }

    function appBody() {
        return newAppBody({
            name: name.trim() || text.nameDefault(),
            link,
            signIn: phase === "found" ? "oauth" : signIn,
            sentAs,
            key,
            oauth,
            headers,
        });
    }

    /**
     * The app this sheet made, made again when the person changed anything it was made from (the way in, a key, a header, the
     * name) after a try that did not finish. Its id comes back as a promise so the sign-in window can open first.
     */
    function theApp(): Promise<string> {
        const body = appBody();
        const from = JSON.stringify(body);
        if (createdId && createdFrom === from) return Promise.resolve(createdId);
        dropUnfinished();
        // Changed since an unanswered try: that try's app is found and taken away first, then this one is made with a new key
        const settled = keyFrom !== from ? settleUncertain() : Promise.resolve();
        if (keyFrom !== from) {
            requestKey = newRequestKey();
            keyFrom = from;
        }
        const sent = { ...body, requestKey };
        return settled.then(async () => await create(sent, from));
    }

    /** Makes the app in Orbit, with the way in the person gave */
    async function create(body: NewApp, from: string): Promise<string> {
        let known = false;
        try {
            const id = parseNewAppId(await botApiService.addMyApp(body));
            if (!id) throw new Error("Orbit did not say which app it made");
            known = true;
            if (closed) {
                // The sheet was closed while Orbit was making it: nobody is left to finish it
                void removeApp(id);
                throw new Error("The sheet was closed");
            }
            createdId = id;
            createdFrom = from;
            uncertain = uncertain.filter((earlier) => earlier.requestKey !== body.requestKey);
            return id;
        } catch (error) {
            console.warn("Could not add the app", error);
            const status = (error as { status?: number } | null)?.status;
            // Orbit says this key was used for another app: the next try starts with a fresh one
            if (status === 409) keyFrom = "";
            // Orbit refusing (a 4xx) made nothing with this try; an answer that never came, or an Orbit that failed, may have made the app.
            // A refused repeat try (too many requests, say) says nothing about an earlier unanswered try with the same key: that one stays
            // to be found.
            const refused = status !== undefined && status < 500;
            const others = uncertain.filter((earlier) => earlier.requestKey !== body.requestKey);
            if (known || status === 409) uncertain = others;
            else if (!refused) uncertain = [...others, body];
            // A closed sheet has nobody left to try again: look for it now
            if (closed) {
                void settleUncertain();
                throw error;
            }
            // "Nothing was added" is only said for an Orbit that refused, with no earlier try of this key still unanswered. A wait that
            // ran out, an answer that could not be read, an Orbit that failed, or "try later" do not say what became of the app.
            const confirmed = refused && status !== 408 && status !== 429;
            const earlier = uncertain.some((pendingTry) => pendingTry.requestKey === body.requestKey);
            trouble = confirmed && !earlier ? "failed" : "unsure";
            orbitWords = trouble === "failed" ? plainWords(error) : "";
            if (trouble === "failed") void findListed();
            throw error;
        }
    }

    // The line about a refused header goes as soon as the header is removed or renamed
    $: if (trouble === "reserved" && reservedHeader(headers) === undefined) trouble = "";

    function headersFine(): boolean {
        const refused = reservedHeader(headers);
        if (refused === undefined) return true;
        reserved = refused;
        trouble = "reserved";
        headersOpen = true;
        return false;
    }

    /** Opens the app's own sign-in page. Called straight from the tap, so the browser lets the window open. */
    async function startSignIn() {
        if (busy || askSignInFirst || !headersFine()) return;
        busy = true;
        trouble = "";
        const creating = theApp();
        // If the window can't open the rejection is not awaited anywhere else; it has already been said on the sheet
        creating.catch(() => undefined);
        const controller = new AbortController();
        signInAbort = controller;
        try {
            const result = await signInInPopup(creating, { signal: controller.signal });
            // A window that could not open answers before the app is made: the sheet stays busy until Orbit has answered, so a
            // second tap cannot make a second app
            await creating.catch(() => undefined);
            // `create()` said so on the sheet while the window was open: the type system cannot see that
            if ((trouble as Trouble) === "failed" || (trouble as Trouble) === "unsure") return;
            if (result === "done") connected();
            else trouble = result === "blocked" ? "blocked" : "stopped";
        } catch (error) {
            console.warn("The sign-in did not finish", error);
            if (trouble === "") trouble = "failed";
        } finally {
            if (signInAbort === controller) signInAbort = undefined;
            // eslint-disable-next-line require-atomic-updates
            busy = false;
        }
    }

    /** A key or no sign-in: nothing opens, the app is connected as soon as it exists */
    async function addApp() {
        if (busy || !canAdd || !headersFine()) return;
        busy = true;
        trouble = "";
        try {
            await theApp();
            connected();
        } catch {
            // said on the sheet by create()
        } finally {
            // eslint-disable-next-line require-atomic-updates
            busy = false;
        }
    }

    function connected() {
        const id = createdId;
        if (!id) return;
        signedIn = true;
        // Done is there and the Apps are read again at once: what the app can do is asked for apart, and only said when it
        // comes back while the sheet still shows this app. Orbit may not say (yet): the sheet then just says "Connected".
        phase = "connected";
        loadMyApps(true).catch((error: unknown) => console.warn("Could not read your apps", error));
        void botApiService
            .getMyAppThings(id)
            .catch(() => undefined)
            .then((answer) => {
                if (!closed && createdId === id) things = parseThings(answer);
            });
    }

    function close() {
        closed = true;
        forgetCheck();
        signInAbort?.abort();
        dropUnfinished();
        void settleUncertain();
        onClose();
    }

    function done() {
        if (createdId) onDone(createdId);
        else onClose();
    }

    function addHeader() {
        headers = [...headers, { id: ++nextHeaderId, key: "", value: "" }];
        headersOpen = true;
    }

    function removeHeader(index: number) {
        headers = headers.filter((_, at) => at !== index);
    }
</script>

<AppSheet
    title={phase === "pick" ? text.howTitle() : text.title()}
    sub={phase === "pick" ? text.howSub() : phase === "connected" ? "" : text.sub()}
    onClose={close}
    closeLabel={text.close()}
    stickyButtons
    testId="addAppSheet"
>
    {#if phase !== "pick"}
        <label class="fl">
            <span class="lb">{text.name()}</span>
            <input
                bind:value={name}
                on:input={onNameInput}
                class="in"
                type="text"
                autocomplete="off"
                disabled={phase === "connected" || busy}
                placeholder={text.namePlaceholder()}
                data-testid="addAppName"
            />
            {#if discovery.name && !nameTouched}<span class="hint" data-testid="addAppNameHint">{text.nameHint()}</span
                >{/if}
        </label>
        <label class="fl">
            <span class="lb">{text.link()}</span>
            <input
                bind:this={linkInput}
                bind:value={link}
                on:input={onLinkInput}
                class="in"
                class:on={phase === "empty"}
                class:wrong={trouble === "refused"}
                type="url"
                inputmode="url"
                autocomplete="off"
                autocapitalize="none"
                spellcheck="false"
                disabled={phase === "connected" || busy}
                placeholder={text.linkPlaceholder()}
                data-testid="addAppLink"
            />
            {#if trouble === "refused" && orbitWords}
                <span class="bad" data-testid="addAppRefused">⚠ {orbitWords}</span>
                {#if listed && onOpenListed}
                    <span class="bad" data-testid="addAppListed"
                        >{text.alreadyListed({ app: listed.name })}<button
                            type="button"
                            class="lnk"
                            data-testid="addAppOpenListed"
                            on:click={() => listed && onOpenListed?.(listed)}
                            >{text.openListed({ app: listed.name })}</button
                        ></span
                    >
                {/if}
            {:else if phase === "empty"}
                <span class="hint" data-testid="addAppLinkHelp">{text.linkHelp()}</span>
            {/if}
        </label>
        {#if notSecure && phase !== "connected"}
            <div class="warn unsafe" data-testid="addAppNotSecure">
                <span>⚠ {text.notSecure()}</span>
                {#if askFirst}
                    <button type="button" class="lnk" data-testid="addAppUseAnyway" on:click={useAnyway}
                        >{text.useAnyway()}</button
                    >
                {/if}
            </div>
        {/if}
        {#if phase === "empty"}
            <a
                class="what"
                href="https://modelcontextprotocol.io/docs/getting-started/intro"
                target="_blank"
                rel="noopener noreferrer"
                data-testid="addAppWhatIsMcp">{text.whatIsMcp()} ↗</a
            >
        {/if}
        {#if phase === "empty" || phase === "checking"}
            <p class="warn" data-testid="addAppWarning">⚠ {text.warning()}</p>
        {/if}
    {/if}

    {#if phase === "checking"}
        <div class="row" data-testid="addAppChecking">
            <span class="ico spin"><IconLoader2 font-size="20" /></span>
            <span class="tx"><span class="t">{text.checking()}</span></span>
        </div>
    {:else if phase === "found"}
        <div class="row" data-testid="addAppFound">
            <span class="ico ok"><IconLock font-size="20" /></span>
            <span class="tx">
                <span class="t">{text.signsIn({ who })}</span>
                <span class="m">{text.signsInFound({ who })}</span>
            </span>
        </div>
    {:else if phase === "connected"}
        <div class="row" data-testid="addAppConnected">
            <span class="ico ok"><IconCircleCheck font-size="20" /></span>
            <span class="tx">
                {#if things}
                    <span class="t">{text.connectedThings({ count: things.length })}</span>
                    <span class="m">{text.connectedList({ things: things.join(", ") })}</span>
                {:else}
                    <span class="t">{text.connected()}</span>
                    <span class="m">{text.connectedNext()}</span>
                {/if}
            </span>
        </div>
    {:else if phase === "pick"}
        <div class="ask">
            <span class="t">{text.howTitle()}</span>
            <span class="m">{text.howSub()}</span>
        </div>
        <div class="opts" role="radiogroup" aria-label={text.howTitle()}>
            <button
                type="button"
                role="radio"
                aria-checked={signIn === "oauth"}
                class="opt"
                class:sel={signIn === "oauth"}
                data-testid="addAppHowOauth"
                on:click={() => {
                    signIn = "oauth";
                    if (!oauthDone) headersOpen = true;
                }}
            >
                <span class="oi"><IconLock font-size="20" /></span>
                <span class="tx"
                    ><span class="t">{text.howOauth()}</span><span class="m">{text.howOauthHint()}</span></span
                >
            </button>
            <button
                type="button"
                role="radio"
                aria-checked={signIn === "key"}
                class="opt"
                class:sel={signIn === "key"}
                data-testid="addAppHowKey"
                on:click={() => (signIn = "key")}
            >
                <span class="oi"><IconKey font-size="20" /></span>
                <span class="tx"><span class="t">{text.howKey()}</span><span class="m">{text.howKeyHint()}</span></span>
            </button>
            <button
                type="button"
                role="radio"
                aria-checked={signIn === "none"}
                class="opt"
                class:sel={signIn === "none"}
                data-testid="addAppHowNone"
                on:click={() => (signIn = "none")}
            >
                <span class="oi"><IconWorld font-size="20" /></span>
                <span class="tx"
                    ><span class="t">{text.howNone()}</span><span class="m">{text.howNoneHint()}</span></span
                >
            </button>
        </div>
        {#if signIn === "key"}
            <label class="fl">
                <span class="lb">{text.key()}</span>
                <input
                    class="in"
                    class:on={key !== ""}
                    type="password"
                    autocomplete="off"
                    bind:value={key}
                    data-testid="addAppKey"
                />
            </label>
            <p class="note" data-testid="addAppKeyNote">{text.keyNote()}</p>
        {/if}
    {/if}

    {#if phase === "found" || phase === "pick"}
        <button
            type="button"
            class="more"
            aria-expanded={headersOpen}
            data-testid="addAppExtra"
            on:click={() => (headersOpen = !headersOpen)}
        >
            <span>{text.advanced()}</span>
            <span class="m">{text.advancedHint()}</span>
            {#if headersOpen}<IconChevronDown font-size="18" />{:else}<IconChevronRight font-size="18" />{/if}
        </button>
        {#if headersOpen}
            {#if phase === "pick" && signIn === "oauth"}
                {#if !oauthDone}<p class="note" data-testid="addAppAdvancedNeeded">{text.advancedNeeded()}</p>{/if}
                <div class="grid">
                    <label class="fl"
                        ><span class="lb">{text.authorizeAddress()}</span><input
                            class="in"
                            type="url"
                            autocomplete="off"
                            bind:value={oauth.authorizeUrl}
                            placeholder={text.authorizePlaceholder()}
                            data-testid="addAppAuthorize"
                        /></label
                    >
                    <label class="fl"
                        ><span class="lb">{text.tokenAddress()}</span><input
                            class="in"
                            type="url"
                            autocomplete="off"
                            bind:value={oauth.tokenUrl}
                            placeholder={text.tokenPlaceholder()}
                            data-testid="addAppToken"
                        /></label
                    >
                    <label class="fl"
                        ><span class="lb">{text.clientId()}</span><input
                            class="in"
                            type="text"
                            autocomplete="off"
                            bind:value={oauth.clientId}
                            placeholder={text.fromService()}
                            data-testid="addAppClientId"
                        /></label
                    >
                    <label class="fl"
                        ><span class="lb">{text.clientSecret()}</span><input
                            class="in"
                            type="password"
                            autocomplete="off"
                            bind:value={oauth.clientSecret}
                            placeholder={text.fromService()}
                            data-testid="addAppClientSecret"
                        /></label
                    >
                </div>
            {:else if phase === "pick" && signIn === "key"}
                <div class="fl">
                    <span class="lb" id="addAppSentAs">{text.sentAs()}</span>
                    <div class="chips" role="radiogroup" aria-labelledby="addAppSentAs">
                        <button
                            type="button"
                            role="radio"
                            aria-checked={sentAs === "bearer"}
                            class="chip"
                            class:sel={sentAs === "bearer"}
                            data-testid="addAppSentBearer"
                            on:click={() => (sentAs = "bearer")}>{text.bearer()}</button
                        >
                        <button
                            type="button"
                            role="radio"
                            aria-checked={sentAs === "api-key"}
                            class="chip"
                            class:sel={sentAs === "api-key"}
                            data-testid="addAppSentApiKey"
                            on:click={() => (sentAs = "api-key")}>{text.apiKey()}</button
                        >
                    </div>
                    <span class="hint">{text.sentAsHint()}</span>
                </div>
            {/if}
            <p class="lb">{text.extraHeaders()}</p>
            <div class="hdrs">
                {#each headers as header, index (header.id)}
                    <div class="hdr">
                        <input
                            class="in"
                            type="text"
                            autocomplete="off"
                            aria-label={text.headerName()}
                            placeholder={text.headerName()}
                            bind:value={header.key}
                            data-testid="addAppHeaderName"
                        />
                        <input
                            class="in"
                            type="text"
                            autocomplete="off"
                            aria-label={text.headerValue()}
                            placeholder={text.headerValue()}
                            bind:value={header.value}
                            data-testid="addAppHeaderValue"
                        />
                        <button
                            type="button"
                            class="hdr-x"
                            aria-label={text.removeHeader()}
                            on:click={() => removeHeader(index)}>×</button
                        >
                    </div>
                {/each}
                <div><PageButton testId="addAppAddHeader" on:click={addHeader}>{text.addHeader()}</PageButton></div>
            </div>
        {/if}
    {/if}

    {#if signInNotSecure && !notSecure}
        <div class="warn unsafe" data-testid="addAppSignInNotSecure">
            <span>⚠ {text.signInNotSecure()}</span>
            {#if askSignInFirst}
                <button
                    type="button"
                    class="lnk"
                    data-testid="addAppUseSignInAnyway"
                    on:click={() => (usedSignInAnyway = signInAddresses)}>{text.useAnyway()}</button
                >
            {/if}
        </div>
    {/if}

    {#if trouble === "failed"}
        <p class="bad" data-testid="addAppFailed">{orbitWords || text.failed()}</p>
    {:else if trouble === "unsure"}
        <p class="bad" data-testid="addAppUnsure">{text.unsure()}</p>
    {:else if trouble === "stopped"}
        <p class="bad" data-testid="addAppStopped">{text.signInStopped()}</p>
    {:else if trouble === "blocked"}
        <p class="bad" data-testid="addAppBlocked">{text.signInBlocked()}</p>
    {:else if trouble === "reserved"}
        <p class="bad" data-testid="addAppReserved">{text.headerReserved({ name: reserved })}</p>
    {/if}

    <svelte:fragment slot="buttons">
        {#if phase === "pick"}
            <PageButton tall disabled={busy} testId="addAppBack" on:click={goBack}>{text.back()}</PageButton>
        {:else}
            <PageButton tall testId="addAppCancel" on:click={close}>{text.cancel()}</PageButton>
        {/if}
        {#if phase === "found"}
            <PageButton
                tall
                go
                disabled={busy || askSignInFirst}
                testId="addAppSignIn"
                on:click={() => void startSignIn()}
                >{busy ? text.waiting() : text.signsInWithButton({ who })}</PageButton
            >
        {:else if phase === "connected"}
            <PageButton tall go testId="addAppDone" on:click={done}>{text.done()}</PageButton>
        {:else if phase === "pick" && signIn === "oauth"}
            <PageButton
                tall
                go
                disabled={busy || !oauthDone || askSignInFirst}
                testId="addAppSaveSignIn"
                on:click={() => void startSignIn()}>{busy ? text.waiting() : text.next()}</PageButton
            >
        {:else if phase === "pick"}
            <PageButton tall go disabled={busy || !canAdd} testId="addAppAdd" on:click={() => void addApp()}
                >{text.next()}</PageButton
            >
        {:else}
            <PageButton
                tall
                go
                disabled={!linkOk || askFirst || phase === "checking"}
                testId="addAppNext"
                on:click={() => void check()}>{trouble === "refused" ? text.tryAgain() : text.add()}</PageButton
            >
        {/if}
    </svelte:fragment>
</AppSheet>

<style>
    .fl {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .lb {
        font-size: 13px;
        font-weight: 600;
        color: rgba(244, 242, 250, 0.82);
    }
    .in {
        width: 100%;
        height: 44px;
        box-sizing: border-box;
        margin: 0;
        padding: 0 12px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.04);
        font: inherit;
        font-size: 14px;
        color: #fff;
    }
    .in.on {
        border-color: rgba(167, 139, 250, 0.7);
    }
    .in::placeholder {
        color: rgba(244, 242, 250, 0.4);
    }
    .in:focus,
    .in:focus-visible {
        outline: none;
        box-shadow: none;
        border-color: rgba(167, 139, 250, 0.7);
    }
    .in:disabled {
        opacity: 0.7;
    }
    .in.wrong {
        border-color: #ff8a7a;
    }
    .warn {
        display: flex;
        gap: 8px;
        margin: 0;
        padding: 9px 11px;
        border-radius: 10px;
        background: #2b2416;
        font-size: 12.5px;
        line-height: 1.4;
        color: #f0c97a;
    }
    .unsafe {
        flex-direction: column;
        align-items: flex-start;
    }
    .lnk {
        margin: 0;
        padding: 0;
        border: 0;
        background: none;
        font: inherit;
        color: #b9a6ff;
        text-decoration: underline;
        cursor: pointer;
    }
    .what {
        align-self: flex-start;
        margin-top: -6px;
        text-decoration: none;
        font-size: 13px;
        color: #b9a6ff;
    }
    .hint {
        font-size: 12.5px;
        color: rgba(244, 242, 250, 0.56);
    }
    .note {
        margin: 0;
        font-size: 12.5px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.56);
    }
    .bad {
        margin: 0;
        font-size: 13px;
        line-height: 1.4;
        color: #ff8a7a;
    }
    .row {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        padding: 6px 8px;
    }
    .ico {
        display: grid;
        place-items: center;
        flex: none;
        width: 28px;
        height: 28px;
        color: rgba(255, 255, 255, 0.85);
    }
    .ico.ok {
        color: #4ade80;
    }
    .ico.spin {
        color: #c4b5fd;
    }
    .ico.spin :global(svg) {
        animation: add-spin 1s linear infinite;
    }
    @keyframes add-spin {
        to {
            transform: rotate(360deg);
        }
    }
    @media (prefers-reduced-motion: reduce) {
        .ico.spin :global(svg) {
            animation: none;
        }
    }
    .tx {
        display: flex;
        flex-direction: column;
        min-width: 0;
    }
    .row .t {
        font-size: 15px;
        font-weight: 700;
    }
    .row .m {
        font-size: 13.5px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.64);
    }
    .ask {
        display: flex;
        flex-direction: column;
        gap: 2px;
        margin-top: 4px;
    }
    .ask .t {
        font-size: 15px;
        font-weight: 700;
    }
    .ask .m {
        font-size: 13px;
        color: rgba(244, 242, 250, 0.64);
    }
    .opts {
        display: flex;
        flex-direction: column;
        gap: 2px;
    }
    .opt {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        min-height: 52px;
        margin: 0;
        padding: 6px 10px;
        border: 0;
        border-radius: 14px;
        background: transparent;
        box-sizing: border-box;
        font: inherit;
        color: #fff;
        text-align: start;
        cursor: pointer;
    }
    .opt.sel {
        background: rgba(134, 41, 252, 0.16);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.45);
    }
    .opt:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: -2px;
    }
    .oi {
        display: grid;
        place-items: center;
        flex: none;
        width: 28px;
        color: rgba(255, 255, 255, 0.85);
    }
    .opt .t {
        font-size: 14px;
        font-weight: 600;
    }
    .opt .m {
        font-size: 12.5px;
        color: rgba(244, 242, 250, 0.64);
    }
    .grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
    }
    .grid .in {
        min-width: 0;
    }
    .chips {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }
    .chip {
        display: inline-flex;
        align-items: center;
        height: 40px;
        margin: 0;
        padding: 0 14px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
        font: inherit;
        font-size: 13.5px;
        font-weight: 600;
        color: #fff;
        cursor: pointer;
    }
    .chip.sel {
        background: rgba(134, 41, 252, 0.22);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.6);
    }
    .chip:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .more {
        display: flex;
        align-items: center;
        gap: 8px;
        min-height: 44px;
        margin: 0;
        padding: 0 4px;
        border: 0;
        background: none;
        color: #fff;
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
    }
    .more span:first-child {
        flex: 1;
        text-align: start;
    }
    .more .m {
        font-weight: 500;
        color: rgba(244, 242, 250, 0.56);
    }
    .hdrs {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }
    .hdr {
        display: grid;
        grid-template-columns: 1fr 1fr 32px;
        align-items: center;
        gap: 8px;
    }
    .hdr .in {
        min-width: 0;
    }
    .hdr-x {
        height: 32px;
        margin: 0;
        padding: 0;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        font: inherit;
        font-size: 18px;
        color: #fff;
        cursor: pointer;
    }
</style>
