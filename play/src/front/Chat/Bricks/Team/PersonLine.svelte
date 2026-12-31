<script lang="ts">
    import MemberWoka from "../../../Components/Input/MemberWoka.svelte";
    import type { Texture } from "./Team";

    /** One person of a Brick's team: their WOKA, name, a line under it, and whatever stands at the end of the row. */
    export let name: string;
    export let line: string;
    export let textures: Texture[] = [];
</script>

<div class="bkpl" data-testid="brickPerson">
    <MemberWoka {name} {textures} />
    <span class="bkpl-tx">
        <span class="bkpl-t">{name}</span>
        <span class="bkpl-m">{line}</span>
    </span>
    <slot />
</div>

<style>
    .bkpl {
        display: flex;
        align-items: center;
        gap: 10px;
        flex: none;
        min-height: 56px;
        padding: 6px 4px;
    }
    .bkpl-tx {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
    }
    .bkpl-t {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 14px;
        font-weight: 600;
    }
    .bkpl-m {
        font-size: 12.5px;
        line-height: 1.3;
        color: rgba(244, 242, 250, 0.64);
    }
</style>
