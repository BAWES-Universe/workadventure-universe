<script lang="ts">
    import { locale } from "../../../i18n/i18n-svelte";
    import { chatTime } from "../Components/Room/MessageTime";
    import { finishedLine, type CallLine } from "./CallHistory";
    import { callReady, callRevision, checkCall, startCall } from "./PrivateCallStore";
    import { IconPhoneCall, IconPhoneOff } from "@wa-icons";

    export let line: CallLine;
    export let mine: boolean;
    export let date: Date | null;
    export let sender: string | undefined;
    $: ar = $locale === "ar-SA";
    $: time = date ? chatTime(date, $locale) : "";
    $: words = !line.missed
        ? finishedLine(line.durationMs, ar)
        : mine
        ? ar
            ? `مكالمة بلا رد في ${time}`
            : `Unanswered call at ${time}`
        : ar
        ? `فاتتك مكالمة في ${time}`
        : `You missed a call at ${time}`;

    let visible = false;
    let allowed = false;
    let revision = 0;
    function watch(node: HTMLElement) {
        if (typeof IntersectionObserver === "undefined") {
            visible = true;
            return;
        }
        const observer = new IntersectionObserver(([entry]) => (visible = entry.isIntersecting));
        observer.observe(node);
        return { destroy: () => observer.disconnect() };
    }
    function refresh(id: string | undefined, _revision: number) {
        const version = ++revision;
        allowed = false;
        if (id)
            void checkCall(id).then((reply) => {
                if (version === revision) allowed = reply?.allowed === true;
            });
    }
    $: refresh($callReady && visible && !mine && line.missed ? sender : undefined, $callRevision);
</script>

<div class="line" dir={ar ? "rtl" : "ltr"} use:watch>
    {#if line.missed}<IconPhoneOff color="#ff9e98" font-size="18" />{:else}<IconPhoneCall
            color="#83e8ad"
            font-size="18"
        />{/if}
    <span>{words}</span>
    {#if allowed && sender}
        <button type="button" on:click={() => sender && startCall(sender)}>{ar ? "معاودة الاتصال" : "Call back"}</button
        >
    {/if}
</div>

<style>
    .line {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: 8px;
        margin: 8px auto;
        width: fit-content;
        max-width: 100%;
        border-radius: 18px;
        background: #ffffff10;
        color: #f7f5fb;
        padding: 4px 12px;
        font-size: 13px;
        min-height: 40px;
    }
    button {
        font: inherit;
        font-weight: 600;
        background: #ffffff12;
        border-radius: 24px;
        padding: 0 14px;
        min-width: 44px;
        min-height: 44px;
        cursor: pointer;
        color: inherit;
    }
    button:focus-visible {
        outline: 2px solid white;
    }
</style>
