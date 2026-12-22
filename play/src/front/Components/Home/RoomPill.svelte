<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { openChat } from "../../Chat/openChat";
    import { navChat } from "../../Chat/Stores/ChatStore";
    import { lookingInStore } from "../../Home/LookIn";
    import { whoIsHereStore } from "../../Stores/WhoIsHereStore";

    /** The room on screen and how many are in it, in the bar. It opens the People tab. */

    $: roomName = $whoIsHereStore.roomName ?? $LL.home.place.thisRoom();
    // The list has the player too once they are in: "You're here" already says that one.
    $: count = $whoIsHereStore.here?.count ?? 0;
    $: line = $lookingInStore
        ? count > 0
            ? $LL.home.place.here(count)
            : $LL.home.place.nobodyHere()
        : count > 1
        ? $LL.home.place.here(count)
        : $LL.home.place.youAreHere();

    function openPeople() {
        navChat.switchToUserList();
        openChat("button");
    }
</script>

<button
    type="button"
    class="room-pill u-surface-flat rounded-xl h-16 @sm/actions:h-14 @xl/actions:h-16"
    aria-label={$LL.home.place.openPeople({ room: roomName })}
    title={roomName}
    data-testid="roomPill"
    on:click={openPeople}
>
    <span class="dot" class:live={!$lookingInStore || count > 0} aria-hidden="true" />
    <span class="text">
        <span class="name">{roomName}</span>
        <span class="line" data-testid="roomPillLine">{line}</span>
    </span>
</button>

<style>
    .room-pill {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
        max-width: 100%;
        margin: 0;
        padding: 0 20px 0 16px;
        color: #fff;
        text-align: start;
        cursor: pointer;
        pointer-events: auto;
        -webkit-tap-highlight-color: transparent;
    }
    .dot {
        flex: none;
        width: 8px;
        height: 8px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.35);
    }
    .dot.live {
        background: #34d399;
    }
    .text {
        display: flex;
        flex-direction: column;
        min-width: 0;
    }
    .name,
    .line {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .name {
        font-size: 15px;
        font-weight: 700;
        line-height: 20px;
    }
    .line {
        font-size: 12.5px;
        line-height: 16px;
        color: rgba(255, 255, 255, 0.7);
    }
    .room-pill:focus-visible {
        outline: none;
        box-shadow: inset 0 0 0 2px #fff;
    }
    @media (hover: hover) {
        .room-pill:hover .name {
            text-decoration: underline;
            text-underline-offset: 3px;
            text-decoration-color: rgba(255, 255, 255, 0.4);
        }
    }
</style>
