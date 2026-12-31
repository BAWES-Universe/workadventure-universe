<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";

    /**
     * At the start of a chat between two people who became friends through "Ask to meet" (approved mock step 18): that
     * they are friends now, and the words that asked, as the bubble of whoever wrote them. It is read from the friendship,
     * not sent again as a chat message.
     */
    export let name: string;
    export let hello: string;
    export let mine: boolean;
</script>

<div class="hello" data-testid="friendHello">
    <p class="line" dir="auto">{mine ? $LL.chat.meet.saidYes({ name }) : $LL.chat.meet.friendsNow()}</p>
    <p class="bubble" class:mine dir="auto">{hello}</p>
</div>

<style>
    .hello {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 4px 16px 10px;
    }
    .line {
        align-self: center;
        margin: 0;
        font-size: 12px;
        text-align: center;
        color: rgba(255, 255, 255, 0.66);
    }
    .bubble {
        align-self: flex-start;
        max-width: 80%;
        margin: 0;
        padding: 8px 12px;
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.08);
        font-size: 14px;
        line-height: 20px;
        color: #fff;
        overflow-wrap: anywhere;
    }
    .bubble.mine {
        align-self: flex-end;
        background: #4156f6;
    }
</style>
