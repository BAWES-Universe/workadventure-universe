<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import PageGroup from "../../external-modules/bots/components/page/PageGroup.svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { newRequestKey } from "./Apps/AddApp";
    import { deleteHandover, loadHandovers, type SavedHandover } from "./BrickHandover";
    import { openBrickChat } from "./BrickChat";
    import { makeMyBrick, myBricksStore } from "./MyBricksStore";
    import { firstFreeLook, lookColour, newBricksLimitLine } from "./NewBrick";
    import { IconFileText } from "@wa-icons";
    import "./BrickGroups.css";

    /**
     * "Handovers" on the Bricks page (universe-ux #145): the notes the person saved. A note whose Brick is gone for good can
     * start a new Brick; any note can be deleted.
     */
    let notes: SavedHandover[] = [];
    let open: string | undefined;
    let sure: string | undefined;
    let busy = false;
    let left = false;
    onDestroy(() => (left = true));

    // Another account on the same page: these notes were the one before's
    let account = 0;

    function read() {
        const asked = account;
        loadHandovers()
            .then((saved) => {
                if (asked === account) notes = saved ?? [];
            })
            .catch((error) => console.error(error));
    }

    onMount(() => {
        read();
        return botApiService.onIdentityChange(() => {
            account++;
            notes = [];
            keys.clear();
            read();
        });
    });

    const sections = (note: SavedHandover) =>
        [
            { title: $LL.chat.brick.handover.did(), lines: note.did },
            { title: $LL.chat.brick.handover.learned(), lines: note.learned },
            { title: $LL.chat.brick.handover.open(), lines: note.open },
            { title: $LL.chat.brick.handover.goodbye(), lines: note.goodbye ? [note.goodbye] : [] },
        ].filter((section) => section.lines.length > 0);

    function remove(note: SavedHandover) {
        // Two taps: it cannot be brought back
        if (sure !== note.id) {
            sure = note.id;
            return;
        }
        if (busy) return;
        busy = true;
        deleteHandover(note.id)
            .then((deleted) => {
                if (deleted) notes = notes.filter((one) => one.id !== note.id);
                else warningMessageStore.addWarningMessage($LL.chat.brick.handover.deleteFailed());
            })
            .catch((error) => console.error(error))
            .finally(() => {
                busy = false;
                sure = undefined;
            });
    }

    // One key for one note until a Brick comes of it: a tap tried again after a dropped connection makes no second Brick
    const keys = new Map<string, string>();

    function make(note: SavedHandover) {
        if (busy) return;
        busy = true;
        const look = firstFreeLook(($myBricksStore ?? []).map((brick) => brick.characterTextureId));
        const requestKey = keys.get(note.id) ?? newRequestKey();
        keys.set(note.id, requestKey);
        let limited = false;
        makeMyBrick($LL.chat.brick.lookName({ colour: lookColour(look, $LL) }), look, {
            requestKey,
            // Orbit keeps the link, and only the owner's own chat with the new Brick ever reads the note
            handoverId: note.id,
            onLimit: (retryAt) => {
                limited = true;
                warningMessageStore.addWarningMessage(newBricksLimitLine(retryAt, $locale, $LL.chat.brick));
            },
        })
            .then(async (made) => {
                if (!made) {
                    if (!limited) warningMessageStore.addWarningMessage($LL.chat.brick.makeFailed());
                    return;
                }
                keys.delete(note.id);
                if (!left) await openBrickChat(made.id);
            })
            .catch((error) => console.error(error))
            .finally(() => {
                busy = false;
            });
    }
</script>

{#if notes.length > 0}
    <div class="bkg" data-testid="handoverList">
        <span class="bkg-cap">{$LL.chat.brick.handover.list()}</span>
        {#each notes as note (note.id)}
            <div class="hl-card" data-testid="handoverCard">
                <PageGroup
                    id={`handover-${note.id}`}
                    icon={IconFileText}
                    title={$LL.chat.brick.handover.title({ name: note.name })}
                    brief={note.gone
                        ? $LL.chat.brick.handover.gone({ name: note.name })
                        : $LL.chat.brick.handover.savedByYou()}
                    open={open === note.id}
                    onToggle={() => {
                        open = open === note.id ? undefined : note.id;
                        sure = undefined;
                    }}
                >
                    <div class="bkg">
                        {#each sections(note) as section (section.title)}
                            <span class="bkg-cap">{section.title}</span>
                            {#each section.lines as line, index (index)}
                                <p class="bkg-lead" dir="auto">{line}</p>
                            {/each}
                        {/each}
                        {#if !note.gone}
                            <div class="hl-row">
                                <PageButton danger disabled={busy} testId="handoverDelete" on:click={() => remove(note)}
                                    >{sure === note.id
                                        ? $LL.chat.brick.handover.deleteSure()
                                        : $LL.chat.brick.handover.delete()}</PageButton
                                >
                            </div>
                        {/if}
                    </div>
                </PageGroup>
                {#if note.gone}
                    <div class="hl-row">
                        <PageButton go disabled={busy} testId="handoverMake" on:click={() => make(note)}
                            >{$LL.chat.brick.handover.make()}</PageButton
                        >
                        <PageButton danger disabled={busy} testId="handoverDelete" on:click={() => remove(note)}
                            >{sure === note.id
                                ? $LL.chat.brick.handover.deleteSure()
                                : $LL.chat.brick.handover.delete()}</PageButton
                        >
                    </div>
                    <p class="bkg-note">{$LL.chat.brick.handover.makeNote({ name: note.name })}</p>
                {/if}
            </div>
        {/each}
    </div>
{/if}

<style>
    .hl-card {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .hl-row {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        padding: 0 4px;
    }
</style>
