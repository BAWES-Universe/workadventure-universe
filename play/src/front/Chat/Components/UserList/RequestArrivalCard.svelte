<script lang="ts">
    import { fly } from "svelte/transition";
    import { LL, locale } from "../../../../i18n/i18n-svelte";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import { requestArrivalStore } from "../../Stores/RequestArrivalStore";
    import { runFriendAction } from "./FriendActions";
    import FriendAvatar from "./FriendAvatar.svelte";
    import FriendMenuButton from "./FriendMenuButton.svelte";
    import { metWhen } from "./Friends";
    import { createLayerPictures } from "./LayerPictures";
    import { messageFirst } from "./MessageFirst";
    import { requestMenuItems } from "./RequestMenu";
    import { IconCheck } from "@wa-icons";

    /**
     * "Khalid wants to be your friend", at the top of the game when a request arrives: the same shape as an invite,
     * with no sound and no countdown. Tapping anywhere else puts it away; the request stays in People › Requests.
     */
    const picture = createLayerPictures();
    let section: HTMLElement | undefined;
    let busy = false;

    $: request = $requestArrivalStore;
    $: line = request
        ? [
              request.sharedWorld,
              request.metRoom
                  ? $LL.chat.friends.youMetIn({
                        room: request.metRoom,
                        when: metWhen(request.metAt, Date.now(), $locale),
                    })
                  : "",
          ]
        : [];
    // A world alone reads as in Requests: "Also in Bawes".
    $: subline = request?.metRoom
        ? line.filter(Boolean).join(" · ")
        : request?.sharedWorld
        ? $LL.chat.friends.sharedWorld({ world: request.sharedWorld })
        : "";

    function canMessage(): boolean {
        try {
            return gameManager.getCurrentGameScene().room.isMatrixChatEnabled;
        } catch {
            return false;
        }
    }

    async function act(uuid: string, name: string, action: "accept" | "ignore" | "block") {
        busy = true;
        requestArrivalStore.dismiss();
        await runFriendAction(uuid, name, action);
        busy = false;
    }

    function onOutside(event: PointerEvent) {
        if (request && section && !section.contains(event.target as Node)) requestArrivalStore.dismiss();
    }

    function onKeyDown(event: KeyboardEvent) {
        if (request && event.key === "Escape") requestArrivalStore.dismiss();
    }
</script>

<svelte:window on:pointerdown|capture={onOutside} on:keydown={onKeyDown} />

{#if request}
    {@const person = request}
    <section
        bind:this={section}
        class="arrival-card pointer-events-auto flex w-full max-w-[400px] flex-col gap-3 rounded-[20px] p-3 text-white"
        role="dialog"
        aria-labelledby="arrival-card-title"
        data-testid="requestArrivalCard"
        transition:fly={{ y: -24, duration: 220 }}
    >
        <div class="flex min-w-0 items-center gap-3">
            <FriendAvatar size="face" picture={picture(person)} />
            <div class="flex min-w-0 flex-col">
                <h2 id="arrival-card-title" class="m-0 text-base font-bold normal-case tracking-normal">
                    {$LL.chat.friends.wantsToBeYourFriend({ userName: person.name })}
                </h2>
                {#if subline}
                    <span class="truncate text-xs text-white/70" data-testid="requestArrivalLine">{subline}</span>
                {/if}
            </div>
        </div>
        <div class="flex items-center gap-2">
            <button
                type="button"
                class="u-cta m-0 flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-full px-4 text-sm font-bold text-white disabled:opacity-60"
                aria-label={$LL.chat.friends.acceptFrom({ userName: person.name })}
                disabled={busy}
                data-testid="requestArrivalAccept"
                on:click={() => act(person.uuid, person.name, "accept")}
            >
                <IconCheck font-size="18" />
                {$LL.chat.friends.accept()}
            </button>
            <button
                type="button"
                class="u-cta-secondary m-0 flex h-11 min-w-0 flex-1 items-center justify-center rounded-full px-4 text-sm font-bold text-white disabled:opacity-60"
                disabled={busy}
                data-testid="requestArrivalNotNow"
                on:click={() => act(person.uuid, person.name, "ignore")}
            >
                {$LL.chat.friends.notNow()}
            </button>
            <FriendMenuButton
                label={$LL.chat.userList.moreActions({ userName: person.name })}
                items={requestMenuItems(
                    person.name,
                    $LL,
                    canMessage()
                        ? () => {
                              requestArrivalStore.dismiss();
                              messageFirst(person.uuid, person.name).catch((e) => console.error(e));
                          }
                        : undefined,
                    () => {
                        act(person.uuid, person.name, "block").catch((e) => console.error(e));
                    }
                )}
            />
        </div>
    </section>
{/if}

<style>
    .arrival-card {
        background: linear-gradient(160deg, rgb(31 28 47 / 0.96), rgb(20 18 30 / 0.97));
        box-shadow: 0 1px 0 rgba(255, 255, 255, 0.08) inset, 0 0 0 1px rgba(167, 139, 250, 0.22),
            0 18px 48px -12px rgba(0, 0, 0, 0.6), 0 0 32px -12px rgba(134, 41, 252, 0.55);
    }
</style>
