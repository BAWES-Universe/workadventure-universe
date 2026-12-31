<script lang="ts">
    // A stand-in for a part of the window that a test does not look at
    export let name: unknown = undefined;
    export let line: unknown = undefined;
    export let badge: unknown = undefined;
    export let wrapLine = false;
    $: void [name, line, badge, wrapLine];
</script>

<div data-stub="true">
    <slot name="icon" />
    <slot />
</div>
