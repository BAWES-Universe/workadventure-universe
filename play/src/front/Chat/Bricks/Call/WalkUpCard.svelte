<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";

    /**
     * Someone walked up while the person is on a call with a bot (game #2004, mock v10 Part 18 picture 8, Desktop 17).
     * "It looks like the card the game shows today when you are Busy": a title, one line, and two pills. "Hold call and
     * talk" holds the call first and then joins the two people; "Not now" leaves the call untouched. Its two actions are
     * the call's own, never the Busy card's: that card's accept resets the person's requested status to Online
     * (BubbleConfirmationModal handleAccept), and a call must never do that (check 63). Nothing here touches the status.
     * It has no Escape shortcut: Escape belongs to whatever menu or sheet is open, and must not answer this card for the
     * person. Until a tap the newcomer hears nothing of the call and the bot hears nothing of them.
     */
    export let name: string;
    export let botName: string;
    export let onHoldAndTalk: () => void;
    export let onNotNow: () => void;
</script>

<div
    class="fixed z-[1000] bottom-0 start-0 right-0 m-auto w-max mobile:w-[98vw] md:max-w-[80%]"
    data-testid="call-walk-up-card"
>
    <div class="popups flex items-end relative w-full justify-center mobile:mb-24 mb-4">
        <div
            class="u-surface pointer-events-auto w-full max-w-[380px] mobile:mx-1 sm:w-[360px] overflow-hidden rounded-2xl text-center text-white"
            role="dialog"
            aria-labelledby="walk-up-title"
        >
            <div class="px-6 pb-1 pt-4">
                <p id="walk-up-title" class="m-0 text-xl font-normal normal-case leading-7">
                    {$LL.chat.brickCall.walkUpTitle({ name })}
                </p>
                <p class="m-0 mt-1.5 text-sm leading-5 text-white/70">
                    {$LL.chat.brickCall.walkUpHold({ bot: botName })}
                </p>
            </div>
            <div class="flex justify-center gap-2 p-3">
                <button
                    type="button"
                    class="u-cta-secondary m-0 flex min-h-11 w-1/2 items-center justify-center rounded-full px-4 text-sm font-bold"
                    data-testid="call-walk-up-stay"
                    on:click={onNotNow}>{$LL.chat.brickCall.notNow()}</button
                >
                <button
                    type="button"
                    class="u-cta m-0 flex min-h-11 w-1/2 items-center justify-center rounded-full px-4 text-sm font-bold"
                    data-testid="call-walk-up-talk"
                    on:click={onHoldAndTalk}>{$LL.chat.brickCall.holdAndTalk()}</button
                >
            </div>
        </div>
    </div>
</div>
