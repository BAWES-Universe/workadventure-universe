<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import type { Invitation } from "../../Home/Invitations";
    import { answerInvitation, answerLater } from "../../Home/Invitations";
    import { universeOf } from "../../Home/RoomFacts";
    import { roomUrlOf } from "../../Home/OrbitPlaces";
    import { homeUniverseStore } from "../../Home/HomeUniverse";
    import Badge from "./Badge.svelte";
    import RoomPicture from "./RoomPicture.svelte";

    /** Someone invited you to their universe: who, as what, and your answer. */
    export let invitation: Invitation;
    /** In You it was put aside already: the other answer is no. */
    export let aside = false;

    let busy: "yes" | "no" | undefined;
    $: words = $LL.home.space;
    // Only a universe one may look into has a picture before joining.
    $: rooms = universeOf(invitation.universe.id);
    $: room = $rooms.places?.worlds.flatMap((world) => world.rooms)[0];

    async function join() {
        busy = "yes";
        try {
            if (await answerInvitation(invitation, true)) homeUniverseStore.open(invitation.universe);
        } finally {
            busy = undefined;
        }
    }
    async function notNow() {
        if (!aside) {
            answerLater(invitation);
            return;
        }
        busy = "no";
        try {
            await answerInvitation(invitation, false);
        } finally {
            busy = undefined;
        }
    }
</script>

<article class="invitation" aria-label={invitation.universe.name} data-testid="invitation">
    <span class="picture">
        <RoomPicture roomUrl={room ? roomUrlOf(room.playPath) : invitation.universe.id} name={room ? room.name : ""} />
    </span>
    <div class="about">
        <Badge id={invitation.universe.id} name={invitation.universe.name} />
        <div class="uh-grow">
            <h3 class="uh-t1">{invitation.universe.name}</h3>
            <p class="uh-t2">
                {invitation.role
                    ? words.invitedAs({ name: invitation.invitedBy, role: invitation.role })
                    : words.invited({ name: invitation.invitedBy })}
            </p>
        </div>
    </div>
    <div class="answers">
        <button
            type="button"
            class="uh-sec"
            disabled={busy !== undefined}
            data-testid="invitationLater"
            on:click={notNow}
        >
            {#if busy === "no"}<span class="uh-spin" />{/if}{aside ? words.decline() : words.notNow()}
        </button>
        <button
            type="button"
            class="uh-cta"
            disabled={busy !== undefined}
            aria-busy={busy === "yes"}
            data-testid="invitationJoin"
            on:click={join}
        >
            {#if busy === "yes"}<span class="uh-spin" />{words.joining()}{:else}{words.join()}{/if}
        </button>
    </div>
</article>

<style>
    .invitation {
        margin: 12px 16px 4px;
        overflow: hidden;
        border-radius: 22px;
        background: #262238;
        box-shadow: 0 0 0 1px rgba(167, 139, 250, 0.35);
    }
    .picture {
        display: block;
        height: 92px;
    }
    .about {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 0 14px;
    }
    .about :global(.uh-pic) {
        margin-top: -18px;
        box-shadow: 0 0 0 3px #262238;
    }
    .about .uh-grow {
        padding-top: 10px;
    }
    .answers {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
        padding: 12px 14px 14px;
    }
</style>
