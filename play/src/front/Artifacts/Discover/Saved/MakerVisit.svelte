<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { wordsFor } from "../../../../i18n/dailyPublishing";
    import { savedWords } from "../../../../i18n/savedGallery";
    import ProfilePinsPage from "../../DailyPublishing/ProfilePinsPage.svelte";
    import { openProject } from "../../DailyPublishing/calendar";
    import { makerPage } from "./api";
    import { openMaker } from "./navigation";
    import "./saved.css";

    // An Orbit visit card carries the player's UUID, not an internal user id.
    // Reuse the public pin already resolved for the maker by Orbit's profile read.
    export let uuid: string;
    export let close: () => void;

    $: w = savedWords($locale);
</script>

{#await makerPage({ action: "visit", userId: uuid }) then maker}
    <div class="saved-gallery" dir={$locale.startsWith("ar") ? "rtl" : "ltr"}>
        <button
            class="row"
            type="button"
            on:click={() => {
                openMaker(maker.handle);
                close();
            }}
        >
            {w.maker} · <bdi>{maker.name}</bdi>
        </button>
        {#if maker.pin}
            {@const pin = maker.pin}
            <ProfilePinsPage
                userId={uuid}
                words={wordsFor($locale)}
                read={() => Promise.resolve({ pins: [{ ...pin, why: pin.why ?? "", makerName: maker.name }] })}
                byPerson
                onOpen={(item) => {
                    // The line above shows the person; the window that opens names the Brick once it knows it.
                    openProject({ ...item, makerName: "" });
                    close();
                }}
            />
        {/if}
    </div>
{:catch}
    <!-- Private maker pages and absent listings keep the visit card unchanged. -->
{/await}
