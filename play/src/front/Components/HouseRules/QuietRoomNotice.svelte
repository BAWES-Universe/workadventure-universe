<script lang="ts">
    import { fly } from "svelte/transition";
    import type { HouseRules } from "@workadventure/messages";
    import { LL } from "../../../i18n/i18n-svelte";
    import { houseRulesStore } from "../../Chat/Stores/HouseRulesStore";
    import { houseRulesRows } from "./HouseRulesRows";
    import type { HouseRulesRow } from "./HouseRulesRows";
    import { IconBell, IconShield, IconUsers, IconVolumeOff, IconX } from "@wa-icons";

    /**
     * Walking into a place with house rules: one line at the top says which applies (in a quiet room, that invites
     * won't reach you); tapping it shows all the rules here.
     */
    let seen: HouseRules | undefined;
    let dismissed = false;
    let open = false;
    let pill: HTMLDivElement | undefined;
    let card: HTMLElement | undefined;

    // Each room you enter starts over.
    $: if ($houseRulesStore !== seen) {
        seen = $houseRulesStore;
        dismissed = false;
        open = false;
    }
    $: rules = !dismissed ? $houseRulesStore : undefined;
    // The line says the first rule the card lists: invites come before friend requests and privacy.
    $: rows = rules ? houseRulesRows(rules) : [];
    // Each rule says its own level. An Orbit that doesn't say leaves one line under the title, as before.
    $: eachSaysItsOwn = rows.some((row) => row.kind !== "elsewhere" && row.by !== undefined);

    function rowText(row: HouseRulesRow, translations: typeof $LL): string {
        const words = translations.chat.houseRules;
        switch (row.kind) {
            case "ringsOff":
                return words.ringsOff();
            case "ringsMembers":
                return words.ringsMembers({ name: row.name });
            case "requestsOff":
                return words.requestsOff();
            case "requestsMembers":
                return words.requestsMembers({ name: row.name });
            case "findByNameOff":
                return words.findByNameOff();
            case "hideRoomName":
                return words.hideRoomName();
            case "elsewhere":
                return row.from === "friends"
                    ? words.elsewhereFriends({ name: row.world })
                    : words.elsewhereFriendsAndMembers({ name: row.world });
        }
    }

    function sourceText(row: HouseRulesRow, place: HouseRules, translations: typeof $LL): string | undefined {
        const words = translations.chat.houseRules;
        if (row.kind === "elsewhere") return undefined;
        switch (row.by) {
            case "room":
                return words.fromRoom();
            case "world":
                return words.fromWorld({ name: place.worldName });
            case "universe":
                return words.fromUniverse({ name: place.universeName });
            default:
                return undefined;
        }
    }

    function onOutside(event: MouseEvent) {
        const target = event.target as Node | null;
        if (open && target && !card?.contains(target) && !pill?.contains(target)) open = false;
    }

    function onKey(event: KeyboardEvent) {
        if (open && event.key === "Escape") open = false;
    }
</script>

<svelte:window on:click|capture={onOutside} on:keydown={onKey} />

{#if rules && rows.length}
    <div
        bind:this={pill}
        class="quiet-surface pointer-events-auto flex h-12 w-full max-w-[366px] items-center rounded-full pe-0.5 text-white"
        role="status"
        data-testid="quietRoomNotice"
        transition:fly={{ y: -16, duration: 200 }}
    >
        <button
            type="button"
            class="m-0 flex h-12 min-w-0 flex-1 items-center gap-2.5 border-0 bg-transparent ps-3.5 text-start text-sm font-semibold text-white"
            aria-expanded={open}
            data-testid="quietRoomRules"
            on:click={() => (open = !open)}
        >
            {#if rows[0].kind === "ringsOff" || rows[0].kind === "ringsMembers"}
                <IconVolumeOff font-size="18" class="shrink-0 text-[#fbbf24]" />
            {:else}
                <IconShield font-size="18" class="shrink-0 text-[#fbbf24]" />
            {/if}
            <span class="min-w-0 truncate">
                {rows[0].kind === "ringsOff" ? $LL.chat.houseRules.notice() : rowText(rows[0], $LL)}
            </span>
        </button>
        <button
            type="button"
            class="m-0 grid h-11 w-11 shrink-0 place-items-center rounded-full border-0 bg-transparent p-0 text-white"
            aria-label={$LL.chat.houseRules.close()}
            data-testid="quietRoomClose"
            on:click={() => (dismissed = true)}
        >
            <span class="grid h-[34px] w-[34px] place-items-center rounded-full bg-white/10">
                <IconX font-size="15" />
            </span>
        </button>
    </div>

    {#if open}
        <section
            bind:this={card}
            class="quiet-surface pointer-events-auto fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom,0px)+80px)] z-[701] mx-auto flex max-h-[60dvh] max-w-[366px] flex-col gap-1 overflow-y-auto rounded-3xl p-4 text-white md:bottom-4"
            role="dialog"
            aria-labelledby="house-rules-title"
            data-testid="houseRulesCard"
            transition:fly={{ y: 24, duration: 200 }}
        >
            <div class="flex min-w-0 items-center gap-3 pb-1">
                <span class="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#fbbf24]/15 text-[#fbbf24]">
                    <IconShield font-size="22" />
                </span>
                <div class="flex min-w-0 flex-col">
                    <h2 id="house-rules-title" class="m-0 text-base font-bold normal-case tracking-normal">
                        {$LL.chat.houseRules.title()}
                    </h2>
                    <span class="text-xs text-white/65">
                        {#if eachSaysItsOwn}
                            <bdi>{rules.roomName}</bdi>
                        {:else}
                            {rules.setBy === "universe"
                                ? $LL.chat.houseRules.setByUniverse({ room: rules.roomName, name: rules.universeName })
                                : $LL.chat.houseRules.setByWorld({ room: rules.roomName, name: rules.worldName })}
                        {/if}
                    </span>
                </div>
            </div>
            <ul class="m-0 list-none p-0">
                {#each rows as row (row.kind)}
                    {@const source = sourceText(row, rules, $LL)}
                    <li class="flex min-h-[40px] items-center gap-3 py-1.5 text-sm font-medium">
                        {#if row.kind === "ringsOff" || row.kind === "ringsMembers"}
                            <IconVolumeOff font-size="18" class="shrink-0 text-[#fbbf24]" />
                        {:else if row.kind === "elsewhere"}
                            <IconBell font-size="18" class="shrink-0 text-white/65" />
                        {:else}
                            <IconUsers font-size="18" class="shrink-0 text-white/65" />
                        {/if}
                        <span class="min-w-0">
                            {rowText(row, $LL)}
                            {#if source}
                                <span class="block text-xs font-normal text-white/55" data-testid="houseRuleSource">
                                    {source}
                                </span>
                            {/if}
                        </span>
                    </li>
                {/each}
            </ul>
            <p class="m-0 text-xs text-white/45">{$LL.chat.houseRules.footer()}</p>
        </section>
    {/if}
{/if}

<style>
    .quiet-surface {
        background: linear-gradient(160deg, rgb(31 28 47 / 0.96), rgb(20 18 30 / 0.97));
        box-shadow: 0 1px 0 rgba(255, 255, 255, 0.08) inset, 0 0 0 1px rgba(167, 139, 250, 0.22),
            0 18px 48px -12px rgba(0, 0, 0, 0.6), 0 0 32px -12px rgba(134, 41, 252, 0.55);
        backdrop-filter: blur(18px) saturate(140%);
        -webkit-backdrop-filter: blur(18px) saturate(140%);
    }
</style>
