<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { canOpenOrbit, openOrbitProfile } from "../../../external-modules/admin-api/index";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import type { HomePerson } from "../../../Home/People";
    import { actOnFriend } from "../../../Home/PersonActions";
    import { homeToastStore } from "../../../Home/HomeToast";
    import { friendsEnabledStore } from "../../../Chat/Stores/FriendsStore";
    import { showReportScreenStore } from "../../../Stores/ShowReportScreenStore";
    import HomeSheet from "../HomeSheet.svelte";
    import SheetAction from "../SheetAction.svelte";
    import { IconForbid, IconReport, IconUserCircle, IconUserMinus } from "@wa-icons";

    /** The rest of what one can do about someone. */
    export let person: HomePerson;
    /** What they wrote, when this is about their request. */
    export let said: string | undefined = undefined;

    $: words = $LL.home.people;

    function profile() {
        homeSheetStore.set(undefined);
        openOrbitProfile(person.uuid);
    }
    function report() {
        homeSheetStore.set(undefined);
        showReportScreenStore.set({ userUuid: person.uuid, userName: person.name, said });
    }
    async function unfriend() {
        if (!(await actOnFriend(person, "remove"))) return;
        homeSheetStore.set(undefined);
        homeToastStore.show(words.friendRemoved({ name: person.name }));
    }
</script>

<HomeSheet label={words.about({ name: person.name })} title={person.name}>
    {#if canOpenOrbit()}
        <SheetAction icon={IconUserCircle} title={words.profile()} testId="personProfile" on:click={profile} />
    {/if}
    {#if person.friend}
        <SheetAction icon={IconUserMinus} title={words.removeFriend()} testId="personUnfriend" on:click={unfriend} />
    {/if}
    {#if $friendsEnabledStore}
        <SheetAction
            icon={IconForbid}
            title={words.block()}
            hint={words.blockHint()}
            danger
            testId="personBlock"
            on:click={() => homeSheetStore.open({ kind: "block", person })}
        />
    {/if}
    <SheetAction
        icon={IconReport}
        title={words.report()}
        hint={words.reportHint()}
        danger
        testId="personReport"
        on:click={report}
    />
</HomeSheet>
