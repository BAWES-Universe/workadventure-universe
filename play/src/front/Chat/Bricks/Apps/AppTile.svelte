<script lang="ts">
    import AppLogo from "./AppLogo.svelte";

    /** One App of the Popular grid: its logo over its short name. */
    export let name: string;
    export let logo: string | null = null;
    export let onTap: () => void;
</script>

<button type="button" class="tl" data-testid="appsPopularTile" on:click={onTap}>
    <AppLogo {name} {logo} size={38} />
    <span class="tl-n">{name.replace(/^Google /, "")}</span>
</button>

<style>
    .tl {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        min-width: 0;
        margin: 0;
        padding: 10px 4px;
        border: 0;
        border-radius: 14px;
        background: #1c1925;
        font: inherit;
        font-size: 12px;
        color: rgba(244, 242, 250, 0.85);
        cursor: pointer;
    }
    @media (hover: hover) {
        .tl:hover {
            background: #242030;
        }
    }
    .tl:focus-visible {
        outline: 2px solid #a78bfa;
    }
    .tl-n {
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
</style>
