<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { openBrickChat, unopenedBricksOf } from "../../Chat/Bricks/BrickChat";
    import { myBricksStore } from "../../Chat/Bricks/MyBricksStore";
    import { openOrbitPage } from "../../external-modules/admin-api/index";
    import { countLocaleStore } from "../../Home/Digits";
    import { hideFirstSteps } from "../../Home/FirstSteps";
    import { glanceStore } from "../../Home/Glance";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import { openHomeTab } from "../../Home/HomeTabs";
    import { homeToastStore } from "../../Home/HomeToast";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { IconChevronRight, IconDoor, IconRobot, IconStar, IconUserPlus } from "@wa-icons";

    /** What a new person can do first, on You until each is done. Being here is the first of them. */

    const unopened = unopenedBricksOf(gameManager.chatConnection);

    $: words = $LL.home.steps;
    $: known = $glanceStore?.firstSteps;
    $: brick = $myBricksStore?.[0];
    $: steps = known
        ? [
              {
                  id: "room",
                  icon: IconDoor,
                  title: words.room(),
                  done: known.room,
                  open: () => openOrbitPage("/admin/rooms/new"),
              },
              {
                  id: "invite",
                  icon: IconUserPlus,
                  title: $LL.home.you.invite(),
                  done: known.invite,
                  open: () => homeSheetStore.set({ kind: "invite" }),
              },
              {
                  id: "star",
                  icon: IconStar,
                  title: words.star(),
                  done: known.star,
                  open: () => homeSheetStore.set({ kind: "open", tab: "rooms" }),
              },
              {
                  id: "brick",
                  icon: IconRobot,
                  title: words.brick(),
                  // Nobody is asked to greet a Brick they don't have.
                  done: !brick || !$unopened.has(brick.id),
                  open: greetBrick,
              },
          ]
        : [];
    $: left = steps.filter(({ done }) => !done);
    $: done = steps.length - left.length + 1;
    const number = (value: number, locale: string) => value.toLocaleString(locale);

    function greetBrick() {
        if (!brick) return;
        openHomeTab("chats");
        openBrickChat(brick.id).catch((error: unknown) => console.error("Could not open the chat", error));
    }
    function hide() {
        hideFirstSteps().catch((error: unknown) => {
            console.error("Could not put the first steps away", error);
            homeToastStore.show($LL.home.looks.notSaved());
        });
    }
</script>

{#if left.length > 0}
    <section aria-label={words.title()} data-testid="firstSteps">
        <div class="uh-sh">
            <h3>{words.title()}</h3>
            <button type="button" data-testid="firstStepsHide" on:click={hide}>{words.hide()}</button>
        </div>
        <div class="uh-box">
            <div class="uh-row k">
                <span class="steps-ring" style="--done: {done / (steps.length + 1)}" aria-hidden="true">
                    <span dir="ltr"
                        >{number(done, $countLocaleStore)}/{number(steps.length + 1, $countLocaleStore)}</span
                    >
                </span>
                <span class="uh-grow">
                    <span class="uh-t1">{words.youAreIn()}</span>
                    <span class="uh-t2">{words.left(left.length)}</span>
                </span>
            </div>
            {#each left as step (step.id)}
                <button type="button" class="uh-row k" data-testid="firstStep-{step.id}" on:click={step.open}>
                    <svelte:component this={step.icon} font-size="24" aria-hidden="true" />
                    <span class="uh-grow uh-t1">{step.title}</span>
                    <IconChevronRight font-size="18" class="rtl:-scale-x-100" aria-hidden="true" />
                </button>
            {/each}
        </div>
    </section>
{/if}

<style>
    .steps-ring {
        display: grid;
        flex: none;
        place-items: center;
        width: 44px;
        height: 44px;
        border-radius: 50%;
        background: conic-gradient(#a78bfa calc(var(--done) * 1turn), rgba(255, 255, 255, 0.14) 0);
    }
    .steps-ring span {
        display: grid;
        place-items: center;
        width: 36px;
        height: 36px;
        border-radius: 50%;
        background: #211e31;
        font-size: 13px;
        font-weight: 700;
    }
</style>
