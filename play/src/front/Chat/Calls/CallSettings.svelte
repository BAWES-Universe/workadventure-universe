<script lang="ts">
    import { locale } from "../../../i18n/i18n-svelte";
    import CallAvatar from "./CallAvatar.svelte";
    import { allowedWhen, doorWords } from "./CallDoorWords";
    import { callReady, callSettings, updateCalls } from "./PrivateCallStore";

    const choices = ["friends", "nobody"] as const;
    let saving = false;
    let failed = false;
    // Shown as chosen while it saves. A refused save falls back to what is stored.
    let choosing: "friends" | "nobody" | undefined;
    $: words = doorWords($locale);
    $: selected = choosing ?? $callSettings?.callFrom;

    function save(action: "set" | "stop", target?: string, from?: "friends" | "nobody") {
        if (saving) return;
        saving = true;
        choosing = from;
        updateCalls(action, target, from)
            .catch(() => false)
            .then((saved) => {
                failed = !saved;
                choosing = undefined;
                saving = false;
            })
            .catch(() => undefined);
    }
</script>

{#if $callReady && $callSettings}
    <div class="calls" dir={$locale === "ar-SA" ? "rtl" : "ltr"} data-testid="private-call-settings">
        <fieldset disabled={saving}>
            <legend>{words.who}</legend>
            {#each choices as choice (choice)}
                <label class:active={selected === choice}>
                    <input
                        type="radio"
                        name="private-call-from"
                        checked={selected === choice}
                        value={choice}
                        on:change={() => save("set", undefined, choice)}
                    />
                    {#if choice === "friends"}
                        {words.friends}
                        <small>{words.also}</small>
                    {:else}
                        {words.nobody}
                    {/if}
                </label>
            {/each}
            <p>{words.quiet}</p>
        </fieldset>
        {#if $callSettings.allowed.length}
            <h3>{words.list}</h3>
            <ul>
                {#each $callSettings.allowed as person (person.uuid)}
                    {@const name = person.name || words.person}
                    <li>
                        <CallAvatar uuid={person.uuid} {name} />
                        <div>
                            <bdi>{name}</bdi>
                            <small>
                                {person.isFriend ? words.friend : words.other}
                                {words.granted(allowedWhen(person.allowedAt, Date.now(), $locale))}
                            </small>
                        </div>
                        <button
                            type="button"
                            disabled={saving}
                            aria-label={words.stopPerson(name)}
                            on:click={() => save("stop", person.uuid)}
                        >
                            {words.stop}
                        </button>
                    </li>
                {/each}
            </ul>
        {/if}
        {#if failed}<p role="status">{words.failed}</p>{/if}
    </div>
{/if}

<style>
    .calls {
        color: white;
        padding: 12px 16px;
        text-align: start;
    }
    fieldset,
    ul {
        margin: 0;
        padding: 0;
        border: none;
        min-width: 0;
    }
    legend,
    h3 {
        padding: 0;
        margin: 0;
        color: #c4b5fd;
        font: inherit;
        font-weight: 700;
        font-size: 13px;
        text-transform: none;
    }
    label,
    button {
        min-height: 44px;
        min-width: 44px;
        padding: 8px 14px;
        border: 1px solid rgb(255 255 255 / 10%);
        border-radius: 16px;
        background: rgb(255 255 255 / 6%);
        color: #fff;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
    }
    label {
        display: grid;
        place-content: center;
        position: relative;
        margin: 8px 0 0;
        text-align: center;
    }
    input {
        position: absolute;
        inset: 0;
        margin: 0;
        width: 100%;
        height: 100%;
        opacity: 0;
        cursor: pointer;
    }
    label.active {
        background: linear-gradient(90deg, #8629fc, #4156f6);
    }
    button:focus-visible,
    label:focus-within {
        outline: 2px solid #c4b5fd;
        outline-offset: 2px;
    }
    small,
    p {
        display: block;
        font-size: 13px;
        font-weight: 400;
        line-height: 1.45;
        color: rgb(255 255 255 / 75%);
    }
    p {
        margin: 10px 0 16px;
    }
    li {
        display: flex;
        gap: 12px;
        align-items: center;
        padding-block: 12px;
        overflow-wrap: anywhere;
    }
    button {
        flex: none;
        margin-inline-start: auto;
        border-radius: 24px;
    }
</style>
