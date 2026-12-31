<script lang="ts">
    // A small picture of the Home page every Brick computer opens on (item 54, mock approved 23 Dec). It is drawn here, not a
    // saved screenshot: it shows nothing that was ever on the computer, and it never wakes it.
    import LL from "../../../../i18n/i18n-svelte";
    import type { OwnBrowser } from "./BrickComputer";
    import { IconDeviceDesktop, IconFolder, IconWorld } from "@wa-icons";

    export let name: string;
    /** The size every computer gets, as Orbit says it; its line is left out when it does not. */
    export let size: OwnBrowser["size"] = null;
</script>

<div class="hp" role="img" aria-label={$LL.chat.brick.browser.homeAbout({ name })} data-testid="brickHomePreview">
    <div class="hp-top">
        <span class="hp-logo"><IconDeviceDesktop font-size="12" /></span>
        <span class="hp-name">{$LL.chat.brick.browser.homeName({ name })}</span>
        <span class="hp-ready">{$LL.chat.brick.browser.homeReady()}</span>
    </div>
    <div class="hp-now">
        <span class="hp-cap">{$LL.chat.brick.browser.homeNow()}</span>
        <span class="hp-h">{$LL.chat.brick.browser.homeReadyNext()}</span>
        <span class="hp-l">{$LL.chat.brick.browser.homeAsk()}</span>
    </div>
    <div class="hp-tiles">
        <span class="hp-tile">
            <IconWorld font-size="12" />
            <span class="hp-t">{$LL.chat.brick.browser.homeSearch()}</span>
        </span>
        <span class="hp-tile">
            <IconFolder font-size="12" />
            <span class="hp-t">{$LL.chat.brick.browser.homeFiles()}</span>
            <span class="hp-l">{$LL.chat.brick.browser.homeFilesKept()}</span>
        </span>
        {#if size}
            <span class="hp-tile">
                <IconDeviceDesktop font-size="12" />
                <span class="hp-t">{$LL.chat.brick.browser.homeThis()}</span>
                <span class="hp-l"
                    >{$LL.chat.brick.browser.homeSize({
                        cpu: size.cpu,
                        memory: size.memoryGb,
                        disk: size.diskGb,
                    })}</span
                >
            </span>
        {/if}
    </div>
    <span class="hp-foot">{$LL.chat.brick.browser.homeWatch()}</span>
</div>

<style>
    .hp {
        display: flex;
        flex-direction: column;
        gap: 6px;
        width: 100%;
        padding: 8px;
        border-radius: 10px;
        background: #13111f;
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
        font-size: 9px;
        line-height: 1.35;
        text-align: start;
    }
    .hp-top {
        display: flex;
        align-items: center;
        gap: 6px;
    }
    .hp-logo {
        display: grid;
        place-items: center;
        flex: none;
        width: 18px;
        height: 18px;
        border-radius: 5px;
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .hp-name {
        flex: 1;
        min-width: 0;
        font-weight: 700;
        font-size: 10px;
    }
    .hp-ready {
        flex: none;
        padding: 1px 8px;
        border-radius: 999px;
        background: rgb(52 211 153 / 0.18);
        color: #6ee7b7;
        font-weight: 700;
    }
    .hp-now,
    .hp-tile {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 6px 8px;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.05);
    }
    .hp-cap {
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: rgba(244, 242, 250, 0.55);
    }
    .hp-h {
        font-size: 11px;
        font-weight: 700;
    }
    .hp-tiles {
        display: flex;
        gap: 6px;
    }
    .hp-tile {
        flex: 1 1 0;
        min-width: 0;
    }
    .hp-t {
        font-weight: 700;
    }
    .hp-l {
        color: rgba(244, 242, 250, 0.64);
    }
    .hp-foot {
        color: rgba(244, 242, 250, 0.5);
        text-align: center;
    }
</style>
