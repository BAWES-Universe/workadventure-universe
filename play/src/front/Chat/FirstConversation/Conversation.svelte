<script lang="ts">
    import { onDestroy } from "svelte";
    import { locale } from "../../../i18n/i18n-svelte";
    import { connectionManager } from "../../Connection/ConnectionManager";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import type { Game } from "../../Phaser/Game/Game";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import LoginScene from "../../Components/Login/LoginScene.svelte";
    import MainModal from "../../Components/Modal/MainModal.svelte";
    import RoomTimeline from "../Components/Room/RoomTimeline.svelte";
    import { wordsAsComposerHtml } from "../Components/Room/ComposerWords";
    import { selectedRoomStore } from "../Stores/SelectRoomStore";
    import { carryAttachmentsOf } from "../Stores/CarriedAttachments";
    import { holdsKeys } from "../Components/Room/ComposerRules";
    import KeyPasteStrip from "../Bricks/Apps/KeyPasteStrip.svelte";
    import { looksLikeAKeyPastedWords } from "../Bricks/Apps/KeyShapes";
    import {
        firstWordsFor,
        forgetFirstWords,
        keepFirstWords,
        rememberContact,
        type Contact,
        type FirstWords,
    } from "./link";
    import { continueChat, continueToApps, resolveContact, type Destination } from "./open";
    import { IconX } from "@wa-icons";

    export let game: Game;
    export let contact: Contact;
    export let go: () => void;

    let named = !!gameManager.getPlayerName();
    let result: Destination | undefined;
    let busy = false;
    let failed = false;
    let words = "";
    let source: FirstWords | undefined;
    let left = false;
    let carryToMap = false;
    $: ar = $locale.startsWith("ar");
    // The message box's own rule: something that looks like a key is never sent to a Brick (game #2044).
    $: keyHeld =
        !!result &&
        typeof result === "object" &&
        "start" in result &&
        holdsKeys({ chatId: result.address }, false) &&
        looksLikeAKeyPastedWords(words);
    // The chat's own menu and timeline change the selection: deleting or leaving the chat clears it.
    const stopFollowing = selectedRoomStore.subscribe((selected) => {
        if (left || !result || typeof result !== "object" || !("room" in result) || selected === result.room) return;
        if (selected) result = { room: selected };
        else enterMap(false);
    });
    onDestroy(() => {
        left = true;
        stopFollowing();
    });

    async function open() {
        named = true;
        result = undefined;
        // Nothing is on screen until this resolves, also when the screen has just been showing another chat.
        selectedRoomStore.set(undefined);
        try {
            const found = await resolveContact(contact);
            if (left) {
                if (carryToMap && typeof found === "object" && "room" in found) void continueChat(found.room);
                return;
            }
            result = found;
            if (typeof found === "object" && "room" in found) selectedRoomStore.set(found.room);
            else if (typeof found === "object") {
                source = firstWordsFor(myChatId(), found.address);
                words = source?.words ?? "";
            }
        } catch {
            if (!left) result = "unavailable";
        }
    }
    if (named) void open();

    const myChatId = () => localUserStore.getChatId() ?? "";
    // Kept as typed, so leaving for the map or a reload loses nothing. A key is never kept (game #2044).
    function keepWords() {
        if (!result || typeof result !== "object" || !("start" in result)) return;
        source = keepFirstWords(myChatId(), result.address, looksLikeAKeyPastedWords(words) ? "" : words);
    }

    async function firstSend() {
        if (busy || keyHeld || !words.trim() || !result || typeof result !== "object" || !("start" in result)) return;
        busy = true;
        failed = false;
        const message = wordsAsComposerHtml(words.trim());
        const { address } = result;
        const account = myChatId();
        const submitted = source;
        let handedOff = false;
        try {
            const room = await result.start();
            if (!room?.sendMessageTracked || myChatId() !== account) {
                failed = true;
                return;
            }
            // A joined room alone does not hold the message. Transfer it only once delivery is confirmed
            // or the room has a retryable local echo with its own Try again and Delete actions.
            const handOff = () => {
                if (handedOff) return;
                handedOff = true;
                if (submitted) forgetFirstWords(account, address, submitted);
                if (myChatId() !== account) return;
                if (!left) {
                    selectedRoomStore.set(room);
                    result = { room };
                } else if (carryToMap) void continueChat(room);
            };
            await room.sendMessageTracked(message, handOff);
            handOff();
        } catch {
            // Without an echo, the original box still holds the words. Never resurrect a discarded echo.
            if (!handedOff) failed = true;
        } finally {
            // eslint-disable-next-line require-atomic-updates -- `busy` guards this function, so nothing else sets it meanwhile
            busy = false;
        }
    }
    function clearKey() {
        words = "";
        keepWords();
    }
    function openApps() {
        void continueToApps();
        enterMap(false);
    }
    function enterMap(keep: boolean) {
        if (left) return;
        left = true;
        carryToMap = keep;
        if (keep && result && typeof result === "object" && "room" in result) {
            carryAttachmentsOf(result.room.id);
            void continueChat(result.room);
        } else selectedRoomStore.set(undefined);
        go();
    }
</script>

<!-- The map's own dialog host is not up yet: dialogs opened from this screen show here. -->
<MainModal />

<div class="first-chat ph-no-capture" dir={ar ? "rtl" : "ltr"}>
    {#if !named}
        <LoginScene {game} onNamed={open} />
    {:else}
        <header>
            <b><i aria-hidden="true" />UNIVERSE</b>
            <button type="button" data-testid="conversationMap" on:click={() => enterMap(true)}
                >{ar ? "اذهب إلى الخريطة" : "Go to the map"}</button
            >
        </header>
        <section>
            {#if !result}
                <div class="center" role="status">{ar ? "جارٍ فتح المحادثة…" : "Opening conversation…"}</div>
            {:else if result === "signin"}
                <div class="center">
                    <button
                        type="button"
                        on:click={() => {
                            rememberContact(contact);
                            connectionManager.goToSignIn();
                        }}>{ar ? "سجّل الدخول لفتح المحادثة" : "Sign in to open this conversation"}</button
                    >
                </div>
            {:else if result === "unavailable"}
                <div class="center" role="alert">
                    {ar ? "تعذّر فتح هذه المحادثة." : "Couldn’t open this conversation."}<button
                        type="button"
                        on:click={open}>{ar ? "حاول مجددًا" : "Try again"}</button
                    >
                </div>
            {:else if "room" in result}
                {#key result.room.id}
                    <RoomTimeline room={result.room} onLeave={() => enterMap(false)} />
                {/key}
            {:else}
                <bdi class="target">{result.address}</bdi>
                <form on:submit|preventDefault={firstSend}>
                    {#if keyHeld}
                        <div class="held"><KeyPasteStrip onClear={clearKey} onApps={openApps} /></div>
                    {/if}
                    <input
                        bind:value={words}
                        on:input={keepWords}
                        disabled={busy}
                        dir="auto"
                        aria-label={ar ? "رسالة" : "Message"}
                        placeholder={ar ? "اكتب رسالتك…" : "Enter your message…"}
                    />
                    <button type="submit" disabled={busy || keyHeld || !words.trim()}>{ar ? "إرسال" : "Send"}</button>
                </form>
            {/if}
            {#if failed}<p role="alert">{ar ? "تعذّر تأكيد الإرسال." : "Couldn’t confirm delivery."}</p>{/if}
            <button type="button" class="close" on:click={() => enterMap(false)} aria-label={ar ? "إغلاق" : "Close"}
                ><IconX font-size="22" /></button
            >
        </section>
    {/if}
</div>

<style>
    .first-chat {
        position: fixed;
        inset: 0;
        z-index: 30;
        background: #181829;
        color: white;
        pointer-events: auto;
        display: flex;
        flex-direction: column;
        align-items: center;
        overflow: auto;
        font-family: Inter, system-ui, sans-serif;
    }
    header,
    section {
        width: min(100%, 720px);
    }
    header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: calc(env(safe-area-inset-top) + 10px) 14px 10px;
    }
    header b {
        font-size: 14px;
        letter-spacing: 0.16em;
        display: flex;
        align-items: center;
        gap: 6px;
    }
    i {
        display: inline-block;
        width: 17px;
        height: 16px;
        transform: skew(-14deg);
        background: linear-gradient(110deg, #ed272a, #ff8d13);
    }
    section {
        display: flex;
        position: relative;
        flex-direction: column;
        flex: 1;
        min-height: 0;
        padding: 9px 8px max(8px, env(safe-area-inset-bottom));
        border-radius: 24px 24px 0 0;
        background: linear-gradient(170deg, #2a2838, #191920);
    }
    section::before {
        content: "";
        display: block;
        width: 48px;
        height: 5px;
        border-radius: 5px;
        background: #ffffff40;
        margin: 0 auto 3px;
        flex: none;
    }
    button {
        font: inherit;
        font-weight: 600;
        padding: 8px 14px;
        border-radius: 22px;
        border: 1px solid #ffffff42;
        background: #ffffff0c;
        cursor: pointer;
        color: white;
    }
    button:disabled {
        opacity: 0.6;
    }
    .close {
        position: absolute;
        inset-inline-end: 12px;
        top: 27px;
        display: grid;
        place-items: center;
        width: 42px;
        height: 42px;
        border: 0;
        background: none;
        padding: 0;
    }
    .center {
        margin: auto;
        display: grid;
        gap: 15px;
        text-align: center;
    }
    .target {
        padding: 24px 50px;
        overflow-wrap: anywhere;
    }
    form {
        margin-top: auto;
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }
    .held {
        flex-basis: 100%;
    }
    input {
        flex: auto;
        min-width: 0;
        padding: 14px;
        border: 1px solid #ffffff42;
        border-radius: 28px;
        background: #ffffff08;
        color: white;
    }
    form button,
    .center button {
        background: linear-gradient(115deg, #9227ed, #5054ed);
    }
</style>
