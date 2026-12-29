<script lang="ts">
    import { onDestroy } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { fieldsBody, keyProblemOf, missingFields, type KeyField, type KeyProblem } from "./Directory";
    import AppSheet from "./AppSheet.svelte";

    /**
     * Connect an App that takes the person's own key. The fields are the ones Orbit says the App asks for, in Orbit's words; a
     * secret one is masked. What is typed goes to Orbit and nowhere else, which passes it on to the App and keeps none of it; every
     * field is emptied once it is sent, and nothing is ever shown again.
     */
    export let appName: string;
    export let appKey: string;
    /** Null when Orbit could not say what the App asks for just now */
    export let fields: KeyField[] | null;
    export let guideUrl: string | null;
    export let onClose: () => void;
    /**
     * The App is connected: its connection's id, and whether the sheet had been closed meanwhile (the connection is made all the
     * same, so the lists learn it; only the move to its page is for a sheet still open)
     */
    export let onConnected: (appId: string, abandoned: boolean) => void;
    /** Orbit says the App needs its one-time setup first: the page reads the App again, which then asks for the setup */
    export let onSetupNeeded: () => void;
    /** Sends what was typed and answers the connection's id; an App of the directory unless said otherwise */
    export let connectWith: (body: Record<string, string>) => Promise<string> = (body) =>
        botApiService.connectAppWithKey(appKey, body);
    /** What is said about where the key goes, when it is not the directory's own way */
    export let safeLine: string | undefined = undefined;
    /**
     * Nothing closes the sheet while the key is being checked, for a caller that would report a closed sheet as "stopped": a
     * request already on its way cannot be called back, and the App may well connect
     */
    export let holdWhileSending = false;

    $: text = $LL.chat.brick.apps.directory;
    let values: Record<string, string> = {};
    let busy = false;
    let problem: KeyProblem | undefined;
    let closed = false;
    /** The fields Orbit said were missing, or the ones left empty when Connect was tapped */
    let empty: string[] = [];

    onDestroy(() => {
        closed = true;
        values = {};
    });

    $: canSend = !busy && fields !== null && fields.length > 0;
    $: held = holdWhileSending && busy;

    /** Cancel, Escape and a tap outside */
    function close() {
        // Asked here as well as of `held`: a tap can land before the button is redrawn
        if (holdWhileSending && busy) return;
        onClose();
    }

    function words(which: KeyProblem): string {
        switch (which) {
            case "refused":
                return text.keyRefused({ app: appName });
            case "missing":
                return text.keyMissing({ app: appName });
            case "unavailable":
                return text.keyUnavailable({ app: appName });
            case "setup":
                return text.keySetup({ app: appName });
            default:
                return text.keyFailed();
        }
    }

    async function send() {
        if (!canSend || !fields) return;
        empty = missingFields(fields, values);
        if (empty.length > 0) {
            problem = "missing";
            return;
        }
        busy = true;
        problem = undefined;
        const body = fieldsBody(fields, values);
        try {
            const id = await connectWith(body);
            // What was typed leaves this window the moment it is sent
            // eslint-disable-next-line require-atomic-updates
            values = {};
            onConnected(id, closed);
        } catch (error) {
            problem = keyProblemOf(error);
            // A key the App did not take stays in the field (masked) so the person can see what to fix; it is dropped when the sheet closes
        } finally {
            busy = false;
        }
    }
</script>

<AppSheet
    title={text.keySheetTitle({ app: appName })}
    sub={text.keySheetSub({ app: appName })}
    onClose={close}
    testId="keyConnectSheet"
    stickyButtons
>
    {#if fields === null || fields.length === 0}
        <p class="kc-bad" data-testid="keyConnectUnknown">{text.keyFieldsUnknown({ app: appName })}</p>
    {:else}
        <form class="kc-form" autocomplete="off" on:submit|preventDefault={() => void send()}>
            {#each fields as field (field.name)}
                <label class="kc-field">
                    <span class="kc-lb"
                        >{field.label}
                        <span class="kc-req">{field.required ? text.keyNeeded() : text.keyOptional()}</span></span
                    >
                    <!-- A secret is a password field: it is never read over a shoulder, and the browser does not offer to keep it -->
                    <input
                        class="kc-in"
                        class:bad={empty.includes(field.name) || problem === "refused"}
                        type={field.secret ? "password" : "text"}
                        name={`app-key-${field.name}`}
                        autocomplete="off"
                        autocapitalize="off"
                        spellcheck="false"
                        placeholder={field.hint ?? ""}
                        value={values[field.name] ?? ""}
                        on:input={(event) => (values = { ...values, [field.name]: event.currentTarget.value })}
                        disabled={busy}
                        data-testid="keyConnectField"
                        data-field={field.name}
                    />
                </label>
            {/each}
            <!-- A form with more than one field still sends on Enter -->
            <button type="submit" class="kc-hidden" tabindex="-1" aria-hidden="true" />
        </form>
        {#if problem}<p class="kc-bad" data-testid="keyConnectProblem">⚠ {words(problem)}</p>{/if}
        {#if guideUrl}
            <p class="kc-help">
                <b>{text.keyWhere()}</b> ·
                <a href={guideUrl} target="_blank" rel="noopener noreferrer" data-testid="keyConnectGuide"
                    >{text.keyGuide({ app: appName })} ↗</a
                >
            </p>
        {/if}
    {/if}
    <p class="kc-help" data-testid="keyConnectSafe">{safeLine ?? text.keySafe({ app: appName })}</p>
    <svelte:fragment slot="buttons">
        <PageButton tall disabled={held} testId="keyConnectCancel" on:click={close}
            >{$LL.chat.brick.apps.cancel()}</PageButton
        >
        {#if problem === "setup"}
            <PageButton tall go testId="keyConnectSetup" on:click={onSetupNeeded}>{text.keySetupButton()}</PageButton>
        {:else if fields && fields.length > 0}
            <PageButton tall go disabled={busy} testId="keyConnectSend" on:click={() => void send()}
                >{busy
                    ? text.keyConnecting()
                    : problem === "refused"
                    ? text.keyTryAgain()
                    : text.keyConnect()}</PageButton
            >
        {/if}
    </svelte:fragment>
</AppSheet>

<style>
    .kc-form {
        display: flex;
        flex-direction: column;
        gap: 10px;
    }
    .kc-field {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .kc-lb {
        font-size: 13px;
        font-weight: 600;
        color: rgba(244, 242, 250, 0.9);
    }
    .kc-req {
        margin-inline-start: 6px;
        font-size: 12px;
        font-weight: 400;
        color: rgba(244, 242, 250, 0.5);
    }
    .kc-in {
        width: 100%;
        height: 46px;
        margin: 0;
        padding: 0 12px;
        border: 0;
        border-radius: 12px;
        background: #0a0814;
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.4);
        box-sizing: border-box;
        font: inherit;
        font-size: 16px;
        color: #f4f2fa;
    }
    .kc-in.bad {
        box-shadow: inset 0 0 0 1px #ff8a7a;
    }
    .kc-in:focus-visible {
        outline: 2px solid #a78bfa;
    }
    .kc-bad {
        margin: 0;
        font-size: 13px;
        line-height: 1.4;
        color: #ff8a7a;
    }
    .kc-help {
        margin: 0;
        font-size: 12.5px;
        line-height: 1.45;
        color: rgba(244, 242, 250, 0.6);
    }
    .kc-help a {
        color: #b9a6ff;
    }
    .kc-hidden {
        position: absolute;
        width: 1px;
        height: 1px;
        padding: 0;
        border: 0;
        opacity: 0;
        pointer-events: none;
    }
</style>
