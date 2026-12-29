<script lang="ts">
    import Woka from "../Woka/Woka.svelte";
    import type { PictureStore } from "../../Stores/PictureStore";
    import type { BotFeeling } from "../../Chat/Bots/BotMood";
    import type { BrickLook } from "../../Chat/Bricks/Brick";
    import BrickPortrait from "./BrickLook/BrickPortrait.svelte";

    export let isCameraDisabled = false;

    /**
     * A component that displays the Woka, the user's name and optionally a dropdown menu
     */

    // The background color is blue if the player has its microphone on
    export let isPlayingAudio = false;

    export let picture: PictureStore;
    export let name: string;
    export let position = "";
    export let grayscale = false;
    export let isBlocked = false;
    /** A small video: the Woka alone when the camera is off, nothing over the video when it's on. */
    export let pictureOnly = false;
    /**
     * A native Brick (a bot wearing one of the twelve Brick looks) has its own face over its picture while the camera is
     * off (Living Bricks). Anyone else keeps the picture.
     */
    export let brickLook: BrickLook | undefined = undefined;
    export let feeling: BotFeeling | undefined = undefined;
    /** The Brick's voice is playing. */
    export let talking = false;
    /** True while the Brick's own face is what the tile shows, so its moving prop can stand in for the work emoji. */
    export let brickReady = false;
</script>

{#if pictureOnly}
    <!-- No name on a small video, but screen readers still say who it is. -->
    <span class="sr-only">{name}</span>
    {#if isCameraDisabled || isBlocked}
        <div class="absolute inset-0 z-30 flex items-center justify-center" style="image-rendering:pixelated">
            <div class="relative h-2/3 aspect-square">
                {#if brickLook}
                    <BrickPortrait
                        src={$picture ?? ""}
                        look={brickLook}
                        {feeling}
                        {talking}
                        small
                        {grayscale}
                        bind:ready={brickReady}
                    />
                {:else}
                    <Woka src={$picture ?? ""} customWidth="100%" {grayscale} />
                {/if}
                <!-- A bot's mood or work emoji (#1667), as on the larger layouts -->
                <slot name="mood" />
            </div>
        </div>
    {/if}
{:else if isCameraDisabled || isBlocked}
    <div class="{position} z-30 responsive-dimension">
        <div class="flex justify-between rounded bg-transparent">
            <div class="relative px-2 py-1 text-white text-sm bold rounded text-nowrap flex flex-col items-center">
                <div
                    class="relative w-8 @[15rem]/videomediabox:w-16 @[25rem]/videomediabox:w-32"
                    style="image-rendering:pixelated"
                >
                    {#if brickLook}
                        <BrickPortrait
                            src={$picture ?? ""}
                            look={brickLook}
                            {feeling}
                            {talking}
                            {grayscale}
                            bind:ready={brickReady}
                        />
                    {:else}
                        <Woka src={$picture ?? ""} customWidth="100%" {grayscale} />
                    {/if}
                    <!-- A bot's mood or work emoji (#1667) -->
                    <slot name="mood" />
                </div>
                <div class="flex items-center">
                    <span class="select-none">{name}</span>
                    <slot />
                </div>
            </div>
        </div>
    </div>
{:else}
    <div class="{position} z-30 responsive-dimension">
        <div
            class="flex justify-between rounded {isPlayingAudio
                ? 'bg-secondary/50 @[17.5rem]/videomediabox:bg-secondary/90'
                : 'bg-contrast/50 @[17.5rem]/videomediabox:bg-contrast/90'}"
        >
            <div
                class="relative @[17.5rem]/videomediabox:backdrop-blur px-2 py-[2px] text-white text-sm text-shadow-md @[17.5rem]/videomediabox:text-shadow-none {$picture
                    ? 'pl-12'
                    : ''} bold rounded text-nowrap select-none"
            >
                {#if $picture}
                    <div class="absolute left-1 -top-1 z-30" style="image-rendering:pixelated">
                        <Woka src={$picture} customWidth="42px" {grayscale} />
                    </div>
                {/if}
                <span class="text-xs @[17.5rem]/videomediabox:text-sm">{name}</span>

                <!--{#if $requestedScreenSharingState === true}-->
                <!--    <ScreenShareIcon />-->
                <!--{/if}-->
            </div>

            <slot />
        </div>
    </div>
{/if}
