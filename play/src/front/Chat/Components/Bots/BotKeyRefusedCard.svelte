<script lang="ts">
    import { onDestroy } from "svelte";
    import { readable, type Readable } from "svelte/store";
    import { KEY_REFUSED_BUTTONS_FOR_MS, keyRefusedButtonsFresh, type BotKeyRefused } from "../../Bots/BotKeyRefused";
    import LL from "../../../../i18n/i18n-svelte";
    import { openBrickMind } from "../../Bricks/Templates/OpenBrick";
    import { IconAlertTriangle, IconBell, IconEye, IconTrash } from "@wa-icons";

    /**
     * The card an owner sees when their own AI key could not answer a Brick (key-refused message, mock approved 8 Dec 2026): the reason in
     * plain words, from a short fixed list the bot server picked, and, when another model or Universe AI could fix it, the two buttons that
     * open the Brick's Mind. Nothing moves until the owner presses and confirms there. Only they see it; no AI wrote it.
     */
    export let keyRefused: BotKeyRefused;
    /** When the card was sent. Its buttons are for the moment it happens: a day later the key may well be fixed, so only the reason stays. */
    export let sentAt: Date | undefined = undefined;
    /** Whether the notice was deleted (by the bot or a room admin): then the reason and the buttons are gone, as for any deleted message. */
    export let deleted: Readable<boolean> = readable(false);
    /** What the card counts the time from: moved on when the day is over, so a card left open past it loses its buttons without a reload. */
    let now = Date.now();
    $: fresh = keyRefusedButtonsFresh(sentAt, now);

    let expiry: ReturnType<typeof setTimeout> | undefined;
    function watchExpiry(at: Date | undefined): void {
        clearTimeout(expiry);
        expiry = undefined;
        if (!at) return;
        const left = at.getTime() + KEY_REFUSED_BUTTONS_FOR_MS - Date.now();
        if (left <= 0) {
            now = Date.now();
            return;
        }
        expiry = setTimeout(() => (now = Date.now()), left + 50);
    }
    $: watchExpiry(sentAt);
    onDestroy(() => clearTimeout(expiry));

    /** A press is checked against the clock too: the buttons are for the moment it happened, whatever the card on the screen still shows. */
    function press(want: "pick-model" | "universe-ai"): void {
        now = Date.now();
        if (!keyRefusedButtonsFresh(sentAt, now)) return;
        openBrickMind(keyRefused.botId, want);
    }

    $: provider = keyRefused.provider || $LL.chat.keyRefused.unknownProvider();
    $: providerFirst = keyRefused.provider || $LL.chat.keyRefused.unknownProviderFirst();
    $: isNotice = keyRefused.kind === "notice";
    $: model = keyRefused.model;

    $: title = isNotice
        ? $LL.chat.keyRefused.titleNotice({ provider, count: 3 })
        : keyRefused.reason === "model_refused"
        ? $LL.chat.keyRefused.titleModelRefused()
        : $LL.chat.keyRefused.titleCouldnt();

    function reasonLine(): string {
        switch (keyRefused.reason) {
            case "key_turned_down":
                return $LL.chat.keyRefused.keyTurnedDown();
            case "request_blocked":
                return $LL.chat.keyRefused.requestBlocked({ providerFirst });
            case "out_of_credit":
                return $LL.chat.keyRefused.outOfCredit({ provider });
            case "model_not_found":
                return $LL.chat.keyRefused.modelNotFound({ providerFirst });
            case "model_no_tools":
                return $LL.chat.keyRefused.modelNoTools();
            case "model_refused":
                return model
                    ? $LL.chat.keyRefused.modelRefused({ providerFirst, model })
                    : $LL.chat.keyRefused.modelRefusedNoModel({ providerFirst });
            case "busy":
                return $LL.chat.keyRefused.busy({ providerFirst });
            case "cut_off":
                return $LL.chat.keyRefused.cutOff();
        }
    }

    $: line =
        isNotice && keyRefused.reason !== "model_no_tools"
            ? model
                ? $LL.chat.keyRefused.notice({ providerFirst, model })
                : $LL.chat.keyRefused.noticeNoModel({ providerFirst })
            : reasonLine();
</script>

{#if $deleted}
    <p
        class="mx-3 mb-3 py-2 px-2 m-0 text-xs flex items-center italic gap-2 opacity-50"
        data-testid="botKeyRefusedDeleted"
    >
        <IconTrash font-size={12} />
        {$LL.chat.messageDeleted()}
    </p>
{:else}
    <div class="key-refused mx-3 mb-3 flex flex-col" data-testid="botKeyRefusedCard" data-reason={keyRefused.reason}>
        <div class="flex items-start gap-2.5">
            {#if isNotice}
                <IconBell class="key-refused-icon" />
            {:else}
                <IconAlertTriangle class="key-refused-icon" />
            {/if}
            <div class="flex min-w-0 flex-col gap-0.5">
                <b class="key-refused-title" dir="auto">{title}</b>
                <p class="key-refused-line m-0" dir="auto">{line}</p>
            </div>
        </div>
        {#if keyRefused.wayOut && fresh}
            <button class="key-refused-cta" on:click={() => press("pick-model")} data-testid="botKeyRefusedPick">
                {$LL.chat.keyRefused.pickModel()}
            </button>
            <button
                class="key-refused-cta key-refused-cta-outline"
                on:click={() => press("universe-ai")}
                data-testid="botKeyRefusedUniverseAi"
            >
                {$LL.chat.keyRefused.useUniverseAi()}
            </button>
        {/if}
        <span class="key-refused-who">
            <IconEye />{isNotice ? $LL.chat.keyRefused.onlyYouOnce() : $LL.chat.keyRefused.onlyYou()}
        </span>
    </div>
{/if}

<style>
    /* The same look as the reply-limit card: the chat's ink, a soft violet ring, one gradient button, one outline button. */
    .key-refused {
        gap: 8px;
        padding: 12px;
        border-radius: 16px;
        color: #fff;
        background: linear-gradient(160deg, rgba(31, 28, 47, 0.96), rgba(20, 18, 30, 0.97));
        box-shadow: 0 0 0 1px rgba(167, 139, 250, 0.22), 0 0 24px -12px rgba(134, 41, 252, 0.55);
        overflow-wrap: anywhere;
    }
    .key-refused :global(.key-refused-icon) {
        width: 20px;
        height: 20px;
        flex: none;
        margin-top: 1px;
        color: #f59e0b;
    }
    .key-refused-title {
        font-size: 14px;
        line-height: 19px;
    }
    .key-refused-line {
        font-size: 13px;
        line-height: 18px;
        color: rgba(255, 255, 255, 0.75);
    }
    .key-refused-cta {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        width: 100%;
        min-height: 44px;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        background: linear-gradient(90deg, #8629fc, #4156f6);
        box-shadow: 0 8px 24px -10px rgba(134, 41, 252, 0.7);
        cursor: pointer;
    }
    .key-refused-cta-outline {
        background: transparent;
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.5);
    }
    .key-refused-who {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 11px;
        color: rgba(255, 255, 255, 0.5);
    }
    .key-refused-who :global(svg) {
        width: 1.2em;
        height: 1.2em;
    }
</style>
