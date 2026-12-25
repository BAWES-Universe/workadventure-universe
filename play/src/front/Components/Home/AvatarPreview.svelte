<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { chatSheetLayoutStore } from "../../Chat/ChatSheetStore";
    import WokaImage from "../Woka/WokaImage.svelte";
    import { getWokaTextureUrl } from "../Woka/WokaData";
    import type { WokaData } from "../Woka/WokaTypes";
    import { IconEdit, IconRotate, IconShuffle } from "@wa-icons";

    /** The picked avatar, big, which turns around; and picking one by chance. */
    export let textures: Record<string, string>;
    export let layers: string[] | null = null;
    export let catalog: WokaData | null;
    /** The way it faces: down, left, right or up. The choices face the same way. */
    export let direction = 0;
    export let onSurprise: () => void;
    export let onBuild: (() => void) | undefined = undefined;

    const NEXT = [2, 0, 3, 1];
    $: words = $LL.home.looks;
</script>

<div class="preview" class:phone={$chatSheetLayoutStore}>
    <div class="spot">
        <WokaImage
            selectedTextures={textures}
            {layers}
            wokaData={catalog}
            getTextureUrl={getWokaTextureUrl}
            canvasSize={$chatSheetLayoutStore ? 96 : 160}
            {direction}
        />
    </div>
    <div class="does">
        <button type="button" class="uh-sec s" data-testid="avatarTurn" on:click={() => (direction = NEXT[direction])}>
            <IconRotate font-size="18" />{words.turnAround()}
        </button>
        <button type="button" class="uh-sec s" data-testid="avatarSurprise" on:click={onSurprise}>
            <IconShuffle font-size="18" />{words.surpriseMe()}
        </button>
        {#if onBuild}
            <button type="button" class="uh-sec s" data-testid="avatarBuild" on:click={onBuild}>
                <IconEdit font-size="18" />{words.buildYourOwn()}
            </button>
        {/if}
    </div>
</div>

<style>
    .preview {
        display: grid;
        gap: 16px;
        padding: 6px 24px 20px;
    }
    .phone.preview {
        display: flex;
        align-items: center;
        padding: 2px 16px 14px;
    }
    .spot {
        display: grid;
        place-items: center;
        height: 290px;
        border-radius: 32px;
        background: radial-gradient(circle at 50% 35%, #4a3f86, #241f3d);
    }
    .phone .spot {
        flex: none;
        width: 132px;
        height: 132px;
    }
    .does {
        display: grid;
        flex: 1;
        gap: 8px;
    }
    .does button {
        justify-content: flex-start;
        gap: 10px;
    }
    /* A phone on its side: the buttons stay in sight under a smaller you. */
    @media (max-height: 500px) {
        .preview:not(.phone) {
            gap: 8px;
            padding: 2px 16px 12px;
        }
        .preview:not(.phone) .spot {
            height: 148px;
            overflow: hidden;
            border-radius: 24px;
        }
        .preview:not(.phone) .does {
            gap: 6px;
        }
    }
</style>
