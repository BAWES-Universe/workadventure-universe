<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { openOrbitPage } from "../../../external-modules/admin-api/index";
    import { orbitInReachStore } from "../../../Home/OrbitReach";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import type { RoleWord } from "../../../Home/OrbitPlaces";
    import { copyUniverseLink, universeLink, universeOf } from "../../../Home/RoomFacts";
    import { openUniverseInvite } from "../../../Home/UniverseInvite";
    import HomeSheet from "../HomeSheet.svelte";
    import SheetAction from "../SheetAction.svelte";
    import { IconEye, IconLink, IconLogout, IconSettings, IconUserPlus, IconUsers, IconWorld } from "@wa-icons";

    /** More about a universe: what those who run it manage, its link, and your membership of it. */
    export let universe: { id: string; name: string };
    export let role: RoleWord | undefined;

    const read = universeOf(universe.id);

    $: words = $LL.home.space;
    $: orbit = $orbitInReachStore;
    $: runs = orbit && (role === "owner" || role === "admin");
    $: page = `/admin/universes/${encodeURIComponent(universe.id)}`;
    $: members = $read.places?.universe.members;
    $: link = universeLink($read.places);

    function open(path: string) {
        homeSheetStore.set(undefined);
        openOrbitPage(path);
    }
    async function copyLink() {
        if (!link) return;
        homeSheetStore.set(undefined);
        await copyUniverseLink(link);
    }
</script>

<HomeSheet label={universe.name} title={universe.name}>
    <div class="uh-scroll">
        {#if runs}
            <SheetAction
                icon={IconSettings}
                title={words.editUniverse()}
                testId="universeEdit"
                on:click={() => open(page)}
            />
            <SheetAction
                icon={IconUsers}
                title={words.membersAndRoles()}
                hint={members === undefined ? undefined : words.memberCount(members)}
                testId="universeRoles"
                on:click={() => open(`${page}/members`)}
            />
            <SheetAction icon={IconEye} title={words.visitors()} on:click={() => open(`${page}/visitors`)} />
            {#if role === "owner"}
                <SheetAction
                    icon={IconWorld}
                    title={words.newWorld()}
                    hint={words.newWorldHint()}
                    on:click={() => open(`/admin/worlds/new?universeId=${encodeURIComponent(universe.id)}`)}
                />
            {/if}
        {/if}
        {#if $read.places?.universe.canInvite}
            <SheetAction
                icon={IconUserPlus}
                title={words.inviteTo({ universe: universe.name })}
                testId="universeInviteMore"
                on:click={() => openUniverseInvite(universe)}
            />
        {/if}
        {#if link}
            <SheetAction icon={IconLink} title={words.copyLink()} testId="universeLink" on:click={copyLink} />
        {/if}
        {#if orbit && role && role !== "owner"}
            <SheetAction
                icon={IconLogout}
                title={words.leave()}
                hint={words.leaveHint()}
                testId="universeMembership"
                on:click={() => open("/admin/memberships")}
            />
        {/if}
    </div>
</HomeSheet>
