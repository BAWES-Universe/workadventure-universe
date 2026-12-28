<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import PageSegment from "../../../external-modules/bots/components/page/PageSegment.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import AppSheet from "./AppSheet.svelte";
    import { refusalWords } from "./AppWords";
    import {
        ALL_ASK,
        SHARE_HEADINGS,
        type Audience,
        type ShareRole,
        type ShareSettings,
        type SharedApp,
    } from "./MapShare";

    /**
     * "Let Greeter use your Gmail?" (approved 24 Dec 2026): who may use the App on this map Brick, and what the Brick may do
     * with it. "Ask" goes to the person whose App it is, never to the person talking. Nothing changes until the button.
     */
    export let botId: string;
    export let botName: string;
    export let connectionId: string;
    export let appName: string;
    export let roles: ShareRole[];
    /** The share being changed; none for an App the Brick does not have yet */
    export let share: SharedApp | undefined = undefined;
    export let onClose: () => void;
    export let onSaved: (serverId: string) => void;

    $: words = $LL.chat.brick.apps.mapShare;
    $: form = $LL.chat.brick.apps.mapForm;

    // A new share starts as narrow as it can be: the person opens it up themselves
    let audience: Audience = share?.audience ?? "onlyMe";
    let chosen = new Set(share?.roleIds ?? []);
    let settings: ShareSettings = { ...(share?.settings ?? ALL_ASK) };
    /** Sent for a share that is there already only when the person picked something here: otherwise it stays as it is */
    let picked = false;
    let saving = false;
    let failed = "";

    $: roleIds = roles.filter((role) => chosen.has(role.id)).map((role) => role.id);
    $: ready = audience !== "roles" || roleIds.length > 0;
    $: headingWords = {
        lookUp: words.lookUp(),
        make: words.make(),
        change: words.change(),
        deleteSend: words.deleteSend(),
    };

    // While it saves the sheet stays: closing it would look like backing out of a choice that is already on its way
    function close() {
        if (!saving) onClose();
    }

    function toggle(id: string) {
        if (!chosen.delete(id)) chosen.add(id);
        chosen = chosen;
    }

    async function save() {
        if (saving || !ready) return;
        saving = true;
        failed = "";
        // What Orbit is told: a choice moved while it answers changes nothing about this save
        const sent = audience;
        try {
            const serverId = await botApiService.setSharedApp(botId, connectionId, {
                audience: sent,
                roleIds: sent === "roles" ? roleIds : [],
                ...(!share || picked ? { settings } : {}),
            });
            // Others will ask them for their OK in their own chat with this Brick
            // (Loaded here: the chat client is heavy and nothing else in this sheet needs it)
            if (sent !== "onlyMe")
                import("../BrickChat")
                    .then(({ makeSureOfBrickChat }) => makeSureOfBrickChat(botId))
                    .catch(() => undefined);
            onSaved(serverId);
        } catch (error) {
            console.warn("Could not share the App", error);
            failed = refusalWords(error, $LL.chat.brick.apps.mapBot.failed());
        } finally {
            // eslint-disable-next-line require-atomic-updates
            saving = false;
        }
    }
</script>

<AppSheet
    title={words.title({ brick: botName, app: appName })}
    onClose={close}
    closeLabel={form.close()}
    testId="map-share-sheet"
    stickyButtons
>
    <!-- While it saves nothing can be moved: a change made then would be dropped when the sheet closes -->
    <fieldset disabled={saving}>
        <span class="lb">{words.who()}</span>
        <div role="radiogroup" aria-label={words.who()} class="opts">
            <label class="opt" class:sel={audience === "everyone"}>
                <span>{words.everyone({ brick: botName })}</span>
                <input type="radio" bind:group={audience} value="everyone" data-testid="map-share-everyone" />
            </label>
            {#if roles.length > 0}
                <div class="opt-box" class:sel={audience === "roles"}>
                    <label class="opt">
                        <span>{words.someRoles()}</span>
                        <input type="radio" bind:group={audience} value="roles" data-testid="map-share-roles" />
                    </label>
                    {#if audience === "roles"}
                        {#each roles as role (role.id)}
                            <label class="role">
                                <input
                                    type="checkbox"
                                    checked={chosen.has(role.id)}
                                    data-testid="map-share-role"
                                    on:change={() => toggle(role.id)}
                                />
                                <span>{role.name}</span>
                            </label>
                        {/each}
                    {/if}
                </div>
            {/if}
            <label class="opt" class:sel={audience === "onlyMe"}>
                <span>{words.onlyMe()}</span>
                <input type="radio" bind:group={audience} value="onlyMe" data-testid="map-share-only-me" />
            </label>
        </div>

        <span class="lb">{words.what()}</span>
        <div>
            {#each SHARE_HEADINGS as heading (heading)}
                <div class="act">
                    <span>{headingWords[heading]}</span>
                    <div class="seg">
                        <PageSegment
                            label={headingWords[heading]}
                            value={settings[heading]}
                            options={[
                                { value: "asksFirst", label: words.ask(), testId: `map-share-${heading}-ask` },
                                { value: "rightAway", label: words.doIt(), testId: `map-share-${heading}-do` },
                                { value: "off", label: words.off(), testId: `map-share-${heading}-off` },
                            ]}
                            onPick={(value) => {
                                picked = true;
                                settings = { ...settings, [heading]: value };
                            }}
                        />
                    </div>
                </div>
            {/each}
            <div class="act">
                <span>{words.payDelete()}</span>
                <div class="seg">
                    <PageSegment
                        label={words.payDelete()}
                        value={settings.payDelete ?? "asksFirst"}
                        options={[
                            { value: "asksFirst", label: words.tap(), testId: "map-share-payDelete-tap" },
                            { value: "off", label: words.off(), testId: "map-share-payDelete-off" },
                        ]}
                        onPick={(value) => {
                            picked = true;
                            settings = { ...settings, payDelete: value === "off" ? "off" : "asksFirst" };
                        }}
                    />
                </div>
            </div>
        </div>
    </fieldset>
    <p class="note">{words.askNote()}</p>
    {#if failed}<p role="alert" class="bad">{failed}</p>{/if}

    <svelte:fragment slot="buttons">
        <PageButton tall disabled={saving} testId="map-share-cancel" on:click={close}>{form.cancel()}</PageButton>
        <PageButton tall go testId="map-share-save" disabled={saving || !ready} on:click={save}
            >{saving
                ? $LL.chat.messageActions.saving()
                : share
                ? $LL.chat.brick.apps.mapBot.save()
                : words.let({ brick: botName })}</PageButton
        >
    </svelte:fragment>
</AppSheet>

<style>
    fieldset {
        display: contents;
    }
    .lb {
        font-size: 13px;
        font-weight: 600;
        color: rgba(244, 242, 250, 0.82);
    }
    .opts {
        display: flex;
        flex-direction: column;
        gap: 2px;
    }
    .opt-box,
    .opts > .opt {
        border-radius: 14px;
        padding: 0 12px;
    }
    .sel {
        background: rgba(134, 41, 252, 0.14);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.7);
    }
    .opt,
    .role {
        display: flex;
        align-items: center;
        gap: 12px;
        min-height: 46px;
        margin: 0;
        font-size: 14px;
        cursor: pointer;
    }
    .opt {
        justify-content: space-between;
        font-weight: 600;
    }
    .role {
        min-height: 44px;
        padding-inline-start: 4px;
    }
    /* A dot for one choice and a tick box for several, the same on every browser and over the game's own form styles */
    input {
        appearance: none;
        flex: none;
        display: grid;
        place-items: center;
        width: 20px;
        height: 20px;
        min-height: 0;
        margin: 0;
        padding: 0;
        border: 2px solid rgba(255, 255, 255, 0.35);
        background: transparent;
        box-shadow: none;
        cursor: pointer;
    }
    input[type="radio"] {
        border-radius: 50%;
    }
    input[type="checkbox"] {
        width: 22px;
        height: 22px;
        border-radius: 6px;
    }
    input:checked {
        border: 0;
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    input[type="radio"]:checked {
        background: radial-gradient(circle, #fff 0 4px, transparent 5px), linear-gradient(135deg, #8629fc, #4156f6);
    }
    input[type="checkbox"]:checked::after {
        content: "";
        width: 5px;
        height: 10px;
        margin-top: -2px;
        border: solid #fff;
        border-width: 0 2px 2px 0;
        transform: rotate(45deg);
    }
    input:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .act {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 4px 10px;
        min-height: 52px;
        font-size: 14px;
        border-top: 1px solid rgba(255, 255, 255, 0.07);
    }
    .act:first-child {
        border-top: 0;
    }
    .seg {
        width: 200px;
        max-width: 100%;
        margin-inline-start: auto;
    }
    .note {
        margin: 0;
        font-size: 13px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.64);
    }
    .bad {
        margin: 0;
        font-size: 13px;
        color: #f5c451;
    }
</style>
