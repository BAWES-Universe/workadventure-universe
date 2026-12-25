<script lang="ts">
    import { onDestroy } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import { copyUniverseLink, universeLink, universeOf } from "../../../Home/RoomFacts";
    import { sendUniverseInvitation, universeInviteStore } from "../../../Home/UniverseInvite";
    import { givenRoleWord } from "../../../Home/OrbitPlaces";
    import Face from "../Face.svelte";
    import HomeSheet from "../HomeSheet.svelte";
    import RoleName from "../RoleName.svelte";
    import { IconChevronDown, IconLink, IconSearch } from "@wa-icons";

    /** Asks someone to join a universe: who, and as what. The answer reaches them in their Space. */
    export let universe: { id: string; name: string };

    const read = universeOf(universe.id);
    const PAUSE_MS = 250;

    let query = $universeInviteStore.query;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    let busy = false;

    $: words = $LL.home.space;
    $: ({ status, people, roles, picked, role } = $universeInviteStore);
    $: link = universeLink($read.places);
    // Who was picked stays in sight while another name is looked for.
    $: shown = picked && !people.some(({ userId }) => userId === picked?.userId) ? [picked, ...people] : people;
    $: title = words.inviteTo({ universe: universe.name });

    onDestroy(() => clearTimeout(waiting));

    function typed() {
        clearTimeout(waiting);
        waiting = setTimeout(() => {
            universeInviteStore.search(query).catch((error) => console.error(error));
        }, PAUSE_MS);
    }
    async function send() {
        busy = true;
        const sent = await sendUniverseInvitation();
        busy = false;
        if (sent) homeSheetStore.back();
    }
</script>

<HomeSheet label={title} {title}>
    <div class="ask uh-scroll">
        <label class="uh-fld">
            <IconSearch font-size="20" aria-hidden="true" />
            <input
                type="search"
                enterkeyhint="search"
                autocomplete="off"
                placeholder={words.inviteSearch()}
                aria-label={words.inviteSearch()}
                data-testid="universeInviteSearch"
                bind:value={query}
                on:input={typed}
            />
        </label>
        {#if shown.length > 0}
            <div class="people" role="group" aria-label={words.tabPeople()} aria-busy={status === "loading"}>
                {#each shown as person (person.userId)}
                    <button
                        type="button"
                        class="person"
                        aria-pressed={picked?.userId === person.userId}
                        data-testid="universeInvitePerson"
                        on:click={() => universeInviteStore.pick(person)}
                    >
                        <Face person={{ woka: person.woka, online: false }} dot={false} size="l" />
                        <span class="name">{person.name}</span>
                    </button>
                {/each}
            </div>
        {/if}
        {#if status === "failed"}
            <p class="uh-hint" role="alert">
                {words.inviteListFailed()}
                <button type="button" class="again" on:click={() => universeInviteStore.retry()}>{words.retry()}</button
                >
            </p>
        {:else if status === "ready" && people.length === 0}
            <p class="uh-hint" role="status">
                {query.trim() ? words.inviteNotFound({ name: query.trim() }) : words.inviteNobody()}
            </p>
        {:else if shown.length === 0}
            <div class="people" aria-busy="true">
                {#each [0, 1, 2, 3] as place (place)}<span class="person uh-sk" />{/each}
            </div>
        {/if}
        {#if picked}
            <button
                type="button"
                class="joins"
                disabled={roles.length === 0}
                data-testid="universeInviteRole"
                on:click={() => homeSheetStore.open({ kind: "universeInviteRole" })}
            >
                <span class="uh-grow">
                    <span class="uh-t2">{words.joinsAs({ name: picked.name })}</span>
                    <RoleName role={role ? givenRoleWord(role) : "member"} own={role} />
                </span>
                {#if roles.length > 0}<IconChevronDown font-size="18" aria-hidden="true" />{/if}
            </button>
        {/if}
    </div>
    <div class="uh-foot">
        <button
            type="button"
            class="uh-cta"
            disabled={!picked || busy}
            aria-busy={busy}
            data-testid="universeInviteSend"
            on:click={send}
        >
            {#if busy}<span class="uh-spin" />{words.inviteSending()}{:else}{words.inviteSend()}{/if}
        </button>
        {#if link}
            <button
                type="button"
                class="uh-sec"
                data-testid="universeInviteLink"
                on:click={() => link && copyUniverseLink(link)}
            >
                <IconLink font-size="18" aria-hidden="true" />{words.copyLinkTo({ universe: universe.name })}
            </button>
        {/if}
    </div>
</HomeSheet>

<style>
    .ask {
        display: grid;
        gap: 12px;
        padding: 0 16px 6px;
    }
    .people {
        display: flex;
        gap: 8px;
        margin-inline: -16px;
        padding: 2px 16px;
        overflow-x: auto;
        scrollbar-width: none;
    }
    .people::-webkit-scrollbar {
        display: none;
    }
    .person {
        display: grid;
        flex: none;
        justify-items: center;
        gap: 7px;
        width: 74px;
        min-height: 78px;
        padding: 8px 4px;
        border-radius: 18px;
        text-align: center;
    }
    .person[aria-pressed="true"] {
        background: rgba(134, 41, 252, 0.28);
        box-shadow: 0 0 0 2px #a78bfa inset;
    }
    .name {
        width: 100%;
        overflow: hidden;
        font-size: 13px;
        font-weight: 600;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .joins {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        min-height: 56px;
        padding: 6px 16px;
        border-radius: 20px;
        background: rgba(255, 255, 255, 0.07);
        box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.14) inset;
        text-align: start;
    }
    .again {
        min-height: 44px;
        padding: 0 8px;
        text-decoration: underline;
    }
</style>
