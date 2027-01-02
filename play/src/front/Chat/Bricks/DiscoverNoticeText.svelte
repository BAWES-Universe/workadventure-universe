<script lang="ts">
    import { locale } from "../../../i18n/i18n-svelte";
    import { sharePanelWords } from "../../../i18n/sharePanel";
    import type { DiscoverNotice } from "./Brick";

    /** The words of a Brick's "isn't on Discover" message, in the reader's language. */
    export let notice: DiscoverNotice;

    $: words = sharePanelWords($locale);
    // The title is set apart so a Latin title inside an Arabic sentence keeps the sentence's direction.
    $: [before, after] = words.noticeLead.split("{title}");
    $: cause = {
        policy_scam: words.noticeScam,
        policy_hate: words.noticeHate,
        policy_violence: words.noticeViolence,
        policy_sexual: words.noticeSexual,
        policy: words.noticeRules,
        secret_found: words.noticeSecret,
    }[notice.reason];
</script>

<p class="notice" dir={$locale.startsWith("ar") ? "rtl" : "ltr"} data-testid="discoverNotice">
    {before}<bdi>{notice.title}</bdi>{after}
    {cause}
</p>

<style>
    .notice {
        margin: 0;
        padding: 6px 8px;
        overflow-wrap: anywhere;
    }
</style>
