<script lang="ts">
    import { onMount } from "svelte";
    import { locale } from "../../../i18n/i18n-svelte";
    import { gameSceneStore } from "../../Stores/GameSceneStore";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import { openDirectChatRoom } from "../Utils";
    import {
        callProblem,
        leaveCall,
        mountPrivateCalls,
        privateCall,
        respond,
        retryHistory,
        startCall,
        toggleCallMute,
    } from "./PrivateCallStore";
    import PrivateCallMedia from "./PrivateCallMedia.svelte";
    import CallAvatar from "./CallAvatar.svelte";
    import { IconMessage, IconMicrophoneOff, IconMicrophoneOn, IconPhoneCall, IconPhoneOff, IconX } from "@wa-icons";

    onMount(mountPrivateCalls);
    let lastSound = "";
    $: ar = $locale === "ar-SA";
    $: call = $privateCall;
    $: name = call?.name || (ar ? "صديق" : "Friend");
    $: incoming = call?.phase === "incoming";
    $: offline = call?.phase === "offline";
    $: elsewhere = call?.phase === "elsewhere";
    $: if (call?.phase === "incoming" && call.callId !== lastSound) {
        lastSound = call.callId;
        $gameSceneStore?.playSound("new-message");
    }
    $: title = incoming
        ? ar
            ? `${name} يتصل بك`
            : `${name} is calling`
        : elsewhere
        ? ar
            ? "في مكالمة على جهاز آخر"
            : "On a call on another device"
        : offline
        ? ar
            ? `${name} غير موجود الآن`
            : `${name} isn't here right now`
        : ar
        ? `لم يرد ${name}`
        : `${name} didn't answer`;
    $: subtitle = incoming
        ? [
              call?.isFriend ? (ar ? "صديق" : "Friend") : "",
              call?.place ? (ar ? `في ${call.place}` : `In ${call.place}`) : "",
          ]
              .filter(Boolean)
              .join(ar ? "، " : ". ")
        : elsewhere
        ? ""
        : offline
        ? ar
            ? "سيعرف أنك اتصلت"
            : "They'll see that you called"
        : ar
        ? "يمكنه رؤية أنك اتصلت"
        : "They can see that you called";
    $: issue =
        $callProblem === "wait"
            ? ar
                ? "انتظر قليلاً قبل معاودة الاتصال"
                : "Wait a little before calling again"
            : $callProblem === "history"
            ? ar
                ? "تعذر حفظ المكالمة في المحادثة"
                : "Couldn't save the call in chat"
            : $callProblem === "denied"
            ? ar
                ? "لا يمكنك الاتصال الآن"
                : "You can't call right now"
            : ar
            ? "المكالمات غير متاحة الآن. سنحاول مجددًا."
            : "Calls are unavailable. Trying again.";
</script>

<PrivateCallMedia />

{#if call?.phase === "ringing"}
    <section class="panel" dir={ar ? "rtl" : "ltr"} aria-label={ar ? "مكالمة صادرة" : "Outgoing call"}>
        <div class="surface head">
            <CallAvatar uuid={call.peerUuid} {name} size={40} />
            <div role="status">
                <strong>{ar ? `جارٍ الاتصال بـ${name}` : `Calling ${name}`}</strong>
                <small><i />{ar ? "يرن" : "Ringing"}</small>
            </div>
            <button
                type="button"
                class="round"
                aria-pressed={call.muted}
                aria-label={ar ? "كتم الميكروفون" : "Mute microphone"}
                on:click={toggleCallMute}
            >
                {#if call.muted}<IconMicrophoneOff font-size="21" />{:else}<IconMicrophoneOn font-size="21" />{/if}
            </button>
            <button
                type="button"
                class="round end"
                aria-label={ar ? "إلغاء الاتصال" : "Cancel call"}
                on:click={leaveCall}><IconPhoneOff font-size="21" /></button
            >
        </div>
        <div class="tiles" aria-hidden="true">
            <div><CallAvatar uuid={call.peerUuid} {name} size={124} /><b>{name}</b></div>
            <div>
                <CallAvatar uuid={localUserStore.getLocalUser()?.uuid ?? ""} name="" size={124} /><b
                    >{ar ? "أنت" : "You"}</b
                >
            </div>
        </div>
    </section>
{:else if call && (incoming || elsewhere || offline || call.phase === "missed")}
    <section class="panel surface card" dir={ar ? "rtl" : "ltr"} aria-label={title} data-testid="private-call-card">
        <div class="head">
            <CallAvatar uuid={call.peerUuid} {name} size={52} />
            <div role="status">
                <strong>{title}</strong>{#if subtitle}<small>{subtitle}</small>{/if}
            </div>
            {#if call.phase === "missed"}
                <button type="button" class="round" aria-label={ar ? "إغلاق" : "Close"} on:click={leaveCall}
                    ><IconX font-size="18" /></button
                >
            {/if}
        </div>
        <div class="actions">
            {#if incoming}
                <button type="button" on:click={() => respond("decline")}>{ar ? "ليس الآن" : "Not now"}</button>
                <button type="button" class="answer" on:click={() => respond("answer")}
                    ><IconPhoneCall font-size="18" />{ar ? "رد" : "Answer"}</button
                >
            {:else if elsewhere}
                <button type="button" class="primary" on:click={() => respond("move")}
                    >{ar ? "نقل المكالمة إلى هنا" : "Move it here"}</button
                >
            {:else}
                {#if offline}
                    <button type="button" on:click={leaveCall}>{ar ? "إغلاق" : "Close"}</button>
                {:else}
                    <button type="button" on:click={() => call && startCall(call.chatId || call.peerUuid)}
                        >{ar ? "اتصل مرة أخرى" : "Call again"}</button
                    >
                {/if}
                {#if call.chatId}
                    <button
                        type="button"
                        class="primary"
                        on:click={() => {
                            if (call?.chatId) void openDirectChatRoom(call.chatId);
                            leaveCall();
                        }}><IconMessage font-size="18" />{ar ? "رسالة" : "Message"}</button
                    >
                {/if}
            {/if}
        </div>
    </section>
{/if}
{#if $callProblem}
    <div class="panel surface problem" role="status" dir={ar ? "rtl" : "ltr"}>
        {issue}
        {#if $callProblem === "history"}<button type="button" on:click={retryHistory}
                >{ar ? "حاول مجددًا" : "Try again"}</button
            >{/if}
        <button
            type="button"
            class="round"
            aria-label={ar ? "إغلاق" : "Close"}
            on:click={() => callProblem.set(undefined)}><IconX font-size="18" /></button
        >
    </div>
{/if}

<style>
    .panel {
        position: fixed;
        inset-inline: 0;
        margin-inline: auto;
        top: max(env(safe-area-inset-top), 12px);
        width: min(588px, calc(100vw - 20px));
        /* Above the chat, which can cover a phone's whole screen, its sheets and a picture opened full screen (9999):
           a call must stay answerable */
        z-index: 10000;
        color: #fff;
        pointer-events: auto;
    }
    .surface {
        background: linear-gradient(155deg, #29253bed, #110e1af5);
        backdrop-filter: blur(20px);
        border: 1px solid #ffffff17;
        border-radius: 22px;
        box-shadow: 0 10px 36px #0005;
        padding: 8px;
    }
    .head,
    .actions,
    .problem {
        display: flex;
        align-items: center;
        gap: 10px;
    }
    .head {
        border-radius: 40px;
    }
    .head > [role="status"] {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
    }
    strong {
        font-size: 16px;
        line-height: 1.3;
    }
    small {
        display: block;
        color: #d2cedd;
        font-size: 13px;
    }
    i {
        display: inline-block;
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #53e387;
        margin-inline-end: 6px;
    }
    .card {
        width: min(410px, calc(100vw - 28px));
        padding: 16px;
    }
    .card strong {
        font-size: 19px;
    }
    .actions {
        margin-top: 15px;
    }
    button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        border: 1px solid #ffffff1c;
        min-width: 44px;
        min-height: 44px;
        padding: 0 14px;
        background: #ffffff15;
        color: #fff;
        border-radius: 40px;
        cursor: pointer;
        font-size: 14px;
        font-weight: 600;
    }
    .actions button {
        flex: 1;
        min-height: 48px;
    }
    button:hover {
        filter: brightness(1.14);
    }
    button:focus-visible {
        outline: 3px solid #fff;
        outline-offset: 2px;
    }
    .round {
        width: 44px;
        height: 44px;
        padding: 0;
    }
    .answer {
        background: linear-gradient(110deg, #138746, #16aa53);
    }
    .primary {
        background: linear-gradient(110deg, #8125ef, #4050ed);
    }
    .end {
        background: #ea6849;
    }
    .tiles {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 9px;
        margin-top: 9px;
        pointer-events: none;
    }
    .tiles > div {
        display: grid;
        place-items: center;
        position: relative;
        border-radius: 18px;
        overflow: hidden;
        background: #221e34eb;
        aspect-ratio: 4/3;
        max-height: 180px;
        border: 1px solid #ffffff24;
    }
    b {
        position: absolute;
        bottom: 8px;
        inset-inline-start: 8px;
        background: #0009;
        font-size: 12px;
        padding: 3px 10px;
        border-radius: 14px;
    }
    .problem {
        top: auto;
        bottom: max(env(safe-area-inset-bottom), 72px);
        justify-content: space-between;
        padding-inline-start: 18px;
    }
    @media (min-width: 800px) {
        .panel {
            top: 74px;
        }
        .problem {
            top: auto;
        }
    }
</style>
