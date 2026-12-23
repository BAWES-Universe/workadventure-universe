<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import type { RoleWord } from "../../Home/OrbitPlaces";

    /** What someone is in a universe, always in the same colour. */
    export let role: RoleWord | undefined;
    /** A role of the universe's own making: its name and colour as they were given. */
    export let own: { name: string; color: string } | undefined = undefined;

    const COLORS: Record<RoleWord, string> = {
        owner: "#e9c74c",
        admin: "#f08a70",
        editor: "#2dd4bf",
        member: "#b9b4cc",
    };
</script>

{#if role}
    <span class="uh-role" style="--uh-role: {COLORS[role]}">{$LL.home.space.role[role]()}</span>
{:else if own}
    <span class="uh-role" style="--uh-role: {own.color}">{own.name}</span>
{/if}
