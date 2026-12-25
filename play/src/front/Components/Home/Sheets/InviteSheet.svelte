<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import { analyticsClient } from "../../../Administration/AnalyticsClient";
    import { inviteLink } from "../../../Chat/Components/inviteLink";
    import { linkWasSent } from "../../../Home/FirstSteps";
    import { homeToastStore } from "../../../Home/HomeToast";
    import { lookingInStore } from "../../../Home/LookIn";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import HomeSheet from "../HomeSheet.svelte";
    import { IconLink } from "@wa-icons";

    /** The link that brings someone to the room on screen, sent the way the person likes. */

    // No scene while a reconnect swaps it: the link still works, without entry points or "next to me".
    const scene = gameManager.tryGetCurrentGameScene();
    const entryPoints = scene?.getStartPositionNames() ?? [];
    const room = scene?.room.roomName?.trim();
    const canShare = typeof navigator.share === "function";

    let nextToMe = false;
    let entryPoint = entryPoints[0] ?? "";
    let linkText: HTMLElement;
    $: words = $LL.chat.inviteFooter;
    let link: string;
    $: refresh(nextToMe, entryPoint);

    onMount(() => analyticsClient.openInvite());

    function refresh(nextToMe: boolean, entryPoint: string): void {
        link = inviteLink({ entryPoint: entryPoints.length > 1 ? entryPoint : "", nextToMe });
    }

    async function copy() {
        // "Next to me" means where the player stands now, so read the position again at the moment of copying.
        refresh(nextToMe, entryPoint);
        analyticsClient.inviteCopyLink();
        if (nextToMe) analyticsClient.inviteCopyLinkWalk(link);
        try {
            await navigator.clipboard.writeText(link);
            linkWasSent();
            homeToastStore.show($LL.home.place.inviteCopied());
        } catch (error) {
            console.error("Could not copy the invite link", error);
            // Nothing to copy with: select the link so it can be copied by hand.
            window.getSelection()?.selectAllChildren(linkText);
        }
    }

    async function share() {
        refresh(nextToMe, entryPoint);
        analyticsClient.inviteCopyLink();
        try {
            await navigator.share({ url: link });
            linkWasSent();
        } catch (error) {
            // Closing the share sheet is not a failure: do not copy behind the person's back.
            if (error instanceof DOMException && error.name === "AbortError") return;
            await copy();
        }
    }
</script>

<HomeSheet label={words.title()} title={words.title()}>
    <div class="uh-scroll invite">
        <p class="uh-mut">{room ? words.hintRoom({ room }) : words.hint()}</p>
        <div class="link">
            <IconLink font-size="18" aria-hidden="true" />
            <span
                class="uh-t2"
                dir="ltr"
                aria-label={words.linkLabel()}
                data-testid="inviteLink"
                data-link={link}
                bind:this={linkText}>{link.replace(/^https?:\/\//, "")}</span
            >
        </div>
        {#if !$lookingInStore || entryPoints.length > 1}
            <div class="uh-box options">
                {#if !$lookingInStore}
                    <label class="uh-row k">
                        <span class="uh-grow">
                            <span class="uh-t1">{words.nextToMe()}</span>
                            <span class="uh-t2">{words.nextToMeHint()}</span>
                        </span>
                        <input type="checkbox" class="switch" bind:checked={nextToMe} data-testid="inviteNextToMe" />
                    </label>
                {/if}
                {#if entryPoints.length > 1}
                    <label class="uh-row k">
                        <span class="uh-grow uh-t1">{words.entryPoint()}</span>
                        <select bind:value={entryPoint} data-testid="inviteEntryPoint">
                            {#each entryPoints as name (name)}
                                <option value={name}>{name}</option>
                            {/each}
                        </select>
                    </label>
                {/if}
            </div>
        {/if}
    </div>
    <div class="uh-foot">
        {#if canShare}
            <button type="button" class="uh-cta" data-testid="inviteShare" on:click={share}>{words.share()}</button>
        {/if}
        <button type="button" class={canShare ? "uh-sec" : "uh-cta"} data-testid="inviteCopy" on:click={copy}>
            {words.copyLink()}
        </button>
    </div>
</HomeSheet>

<style>
    .invite {
        display: grid;
        gap: 12px;
        padding-inline: 16px;
    }
    .link {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
        height: 52px;
        padding: 0 18px;
        border-radius: 26px;
        background: rgba(255, 255, 255, 0.07);
        box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.14) inset;
    }
    .options {
        margin: 0;
    }
    .switch {
        position: relative;
        flex: none;
        width: 50px;
        height: 30px;
        margin: 0;
        border: 0;
        border-radius: 15px;
        appearance: none;
        background: rgba(255, 255, 255, 0.16);
        cursor: pointer;
    }
    .switch::before {
        content: "";
        position: absolute;
        top: 3px;
        inset-inline-start: 3px;
        width: 24px;
        height: 24px;
        border-radius: 12px;
        background: #fff;
        transition: inset-inline-start 0.18s;
    }
    .switch:checked {
        background: var(--uh-grad);
    }
    .switch:checked::before {
        inset-inline-start: 23px;
    }
    select {
        max-width: 55%;
        height: 40px;
        margin: 0;
        padding: 0 14px;
        border: 0;
        border-radius: 20px;
        background: rgba(255, 255, 255, 0.1);
        color: #fff;
        font-size: 16px;
    }
    select option {
        background: #1f1c2f;
    }
</style>
