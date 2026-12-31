<script lang="ts">
    import ActionBarButton from "../ActionBarButton.svelte";
    import { discoverInFrontStore, toggleDiscover } from "../../../Artifacts/Discover/button";
    import { discoverWords } from "../../../../i18n/discover";
    import { locale } from "../../../../i18n/i18n-svelte";
    import { IconCompass } from "@wa-icons";

    // Discover: what people made. Its own pill beside Rooms (MenuStore's right items), in the menu when the bar has no
    // room for it, for everyone, guests included. Phones have it in the zoom column (ExplorerMenu.svelte).

    // Set by the action bar for the right items; the pill draws its own ends and margin.
    // svelte-ignore unused-export-let
    export let first: boolean | undefined = undefined;
    export let classList: string | undefined = undefined;

    $: words = discoverWords($locale);
</script>

<ActionBarButton
    on:click={toggleDiscover}
    label={words.title}
    boldLabel={true}
    first={true}
    last={true}
    classList="group/btn-discover ms-1 @md/actions:ms-2 @xl/actions:ms-4 {classList ?? ''}"
    tooltipTitle={words.title}
    desc={words.line}
    disabledHelp={$discoverInFrontStore}
    state={$discoverInFrontStore ? "open" : "normal"}
    dataTestId="discover-button"
>
    <IconCompass font-size="20" class="text-white" />
</ActionBarButton>
