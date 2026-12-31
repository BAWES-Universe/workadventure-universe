<script lang="ts">
    import { onMount } from "svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { loadSkills } from "../Skills/BrickSkillStore";
    import { lessons, type Lesson } from "./lesson";
    import LessonCard from "./LessonCard.svelte";

    export let botId: string;
    export let name: string;
    export let language: string;
    export let refresh: string | undefined = undefined;

    let cards: Lesson[] = [];
    let active = false;
    let busy = false;
    let failed = false;
    let known = false;
    let again = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const learned = new Set<string>();
    $: ar = language.startsWith("ar");
    $: if (refresh && active) void read();

    function stop() {
        active = false;
        clearTimeout(timer);
        cards = [];
        learned.clear();
    }
    function wake() {
        if (document.hidden) return;
        void read();
    }
    function install(answer: unknown) {
        if (!active) return;
        cards = lessons(answer);
        known = true;
        failed = false;
        for (const card of cards) {
            if (card.kind !== "learned" || learned.has(card.id)) continue;
            learned.add(card.id);
            void loadSkills(botId);
            void botApiService.tellBrickChanged(botId).catch(() => undefined);
        }
    }
    async function read() {
        if (!active || document.hidden) return;
        if (busy) {
            again = true;
            return;
        }
        busy = true;
        try {
            install(await botApiService.teachingInbox(botId, { action: "inbox" }));
        } catch {
            cards = [];
            failed = known;
        } finally {
            // eslint-disable-next-line require-atomic-updates -- one call at a time: "busy" holds off the next
            busy = false;
            schedule();
        }
    }
    function schedule() {
        if (!active) return;
        clearTimeout(timer);
        if (again) {
            again = false;
            void read();
            return;
        }
        // As for GitHub's Events API check the active inbox once a minute. DM traffic
        // and returning to the tab refresh immediately. https://docs.github.com/en/rest/activity/events
        timer = setTimeout(wake, 60_000);
    }

    async function send(change: Record<string, unknown>) {
        if (!active || busy) throw new Error("Unavailable");
        busy = true;
        try {
            const result = await botApiService.teachingInbox(botId, change);
            if (!active) throw new Error("Gone");
            if (change.action !== "preview") install(result);
            return result;
        } catch (error) {
            again = true;
            throw error;
        } finally {
            // eslint-disable-next-line require-atomic-updates -- one call at a time: "busy" holds off the next
            busy = false;
            schedule();
        }
    }
    async function thank(id: string, action: "thank" | "undo") {
        if (!active || busy) throw new Error("Unavailable");
        busy = true;
        try {
            const result = (await botApiService.lessonThanks(id, action)) as { ok?: boolean };
            if (result?.ok !== true) throw new Error("Not confirmed");
        } finally {
            // eslint-disable-next-line require-atomic-updates -- one call at a time: "busy" holds off the next
            busy = false;
            await read();
        }
    }
    function openPage() {
        if (active) window.dispatchEvent(new CustomEvent("universe:brick-page", { detail: { id: botId } }));
    }
    onMount(() => {
        active = true;
        const off = botApiService.onIdentityChange(stop);
        document.addEventListener("visibilitychange", wake);
        if (!refresh) void read();
        return () => {
            stop();
            off();
            document.removeEventListener("visibilitychange", wake);
        };
    });
</script>

{#if failed}
    <li role="status" dir={ar ? "rtl" : "ltr"}>
        {ar ? "تعذّر جلب طلبات التعليم. سأحاول مجددًا." : "I couldn’t get the teaching cards. I’ll try again."}
    </li>
{/if}
{#each cards as card (card.id)}
    <li>
        <LessonCard {card} {name} {ar} {send} {thank} {openPage} disabled={busy} />
    </li>
{/each}
