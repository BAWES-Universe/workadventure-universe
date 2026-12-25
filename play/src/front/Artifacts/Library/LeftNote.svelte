<script lang="ts">
    import { locale } from "../../../i18n/i18n-svelte";
    import { fill, libraryWords } from "../../../i18n/library";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import { fetchTeams } from "./api";
    import { told, wasTold } from "./state";
    import { IconInfoCircle } from "@wa-icons";

    /** Said once, in Yours, to someone who is no longer in a team they added team copies to. */
    export let visible: boolean;

    let note: { name: string; items: number } | undefined;
    let turn = 0;
    $: words = libraryWords($locale);
    $: if (visible && localUserStore.isLogged()) void look();
    else turn++;

    async function look() {
        const request = ++turn;
        try {
            const { left } = await fetchTeams();
            const team = left.find((t) => !wasTold(t.id));
            if (request !== turn || !team) return;
            note = team;
            // Seen now: the next time the window opens there is nothing to say
            told(team.id);
        } catch {
            // The note can wait for the next opening
        }
    }
</script>

{#if note}
    <div class="strip" role="status" data-testid="libraryLeftNote">
        <IconInfoCircle font-size="18" />
        <span>
            <b>{fill(words.youLeft, { team: note.name })}</b>
            {note.items === 1
                ? words.youLeftBodyOne
                : fill(words.youLeftBody, { count: note.items.toLocaleString($locale) })}
        </span>
    </div>
{/if}

<style>
    .strip {
        display: flex;
        gap: 10px;
        align-items: flex-start;
        padding: 10px 12px;
        border-radius: 12px;
        background: rgba(56, 189, 248, 0.1);
        border: 1px solid rgba(56, 189, 248, 0.35);
        font-size: 13px;
        line-height: 1.4;
    }
    .strip b {
        display: block;
        font-size: 14px;
    }
</style>
