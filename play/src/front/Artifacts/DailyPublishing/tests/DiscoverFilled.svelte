<script lang="ts">
    import DailyPublishing from "../DailyPublishing.svelte";

    // Test shell: the gallery with something in its Discover slot.
    export let visible: boolean;
</script>

<DailyPublishing {visible}><p slot="discover">Discover content</p></DailyPublishing>
