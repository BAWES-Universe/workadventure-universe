<script lang="ts">
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import BrickPicture from "../BrickPicture.svelte";
    import ConfirmCard from "./ConfirmCard.svelte";
    import { joinNames, type BrickInvite } from "./Team";

    /**
     * A Brick someone shared with the person (mock 22 Dec, "What Sara sees"): who shared it, what it is for, who is in it,
     * and what stays theirs, before they say yes.
     */
    export let invite: BrickInvite;
    export let busy = false;
    export let onAnswer: (join: boolean) => void;

    $: t = $LL.chat.brick.team;
    $: title = invite.handOver
        ? t.takeOverAsk({ brick: invite.name })
        : invite.part === "runs"
        ? invite.invitedBy
            ? t.inviteRun({ brick: invite.name, name: invite.invitedBy })
            : t.inviteRunNoName({ brick: invite.name })
        : invite.invitedBy
        ? t.inviteUse({ brick: invite.name, name: invite.invitedBy })
        : t.inviteUseNoName({ brick: invite.name });
    // The line under the question: what it is for, and who else is in it (not the person who shared it, named above)
    $: others = invite.with.filter((name) => name !== invite.invitedBy);
    $: inIt = others.length > 0 ? t.inIt({ names: joinNames(invite.with, $locale) }) : "";
</script>

<ConfirmCard
    eyebrow={invite.handOver
        ? invite.invitedBy
            ? t.leavingAsks({ name: invite.invitedBy })
            : t.leavingAsksNoName()
        : invite.universe
        ? t.sharedWithUniverse({ universe: invite.universe })
        : invite.invitedBy
        ? t.sharedWithYou({ name: invite.invitedBy })
        : t.sharedWithYouNoName()}
    {title}
    yes={invite.handOver ? t.takeOverYes() : t.join()}
    no={t.notNow()}
    {busy}
    testId="brickInvite"
    onYes={() => onAnswer(true)}
    onNo={() => onAnswer(false)}
>
    <!-- Someone asked to take it over is in it already: they know what it is -->
    {#if !invite.handOver}
        <span class="bki-pic"><BrickPicture look={invite.characterTextureId} size={64} /></span>
        {#if invite.description || inIt}
            <p>{[invite.description, inIt].filter(Boolean).join(" ")}</p>
        {/if}
    {/if}
    <ul class="bki-list">
        <li>{invite.part === "runs" ? t.canRun() : t.canUse()}</li>
        {#if invite.handOver}<li>{t.takeOverComes()}</li>{/if}
        <li>{t.chatPrivate()}</li>
        <!-- Whose usage it is, and who can change what they are paying for, before they say yes -->
        {#if !invite.handOver}
            <li>{invite.keyLent ? t.usesTheirsWhereLent() : t.usesYours()}</li>
            {#if invite.part !== "runs"}<li>{t.runnersChange()}</li>{/if}
        {/if}
        <!-- Neither is so for whoever holds it: they can give it Apps, and leave only by handing it on -->
        {#if !invite.handOver}<li>{t.neverYours()}</li>{/if}
    </ul>
    {#if !invite.handOver}<span class="bki-small">{t.leaveAnyTime()}</span>{/if}
</ConfirmCard>

<style>
    .bki-pic {
        display: grid;
        place-items: center;
        padding: 8px 0;
    }
    .bki-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin: 4px 0;
        padding: 0;
        list-style: none;
        font-size: 13.5px;
        line-height: 1.4;
    }
    .bki-list li {
        display: flex;
        gap: 10px;
    }
    .bki-list li::before {
        content: "✓";
        flex: none;
        color: #86efac;
    }
    .bki-small {
        font-size: 12.5px;
        color: rgba(244, 242, 250, 0.64);
    }
</style>
