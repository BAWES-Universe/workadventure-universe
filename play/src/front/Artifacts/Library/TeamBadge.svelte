<script lang="ts">
    export let name: string;
    export let round = false;
    export let size = 24;
    // The same name always gets the same colour, on every screen
    $: tone = Array.from(name).reduce((n, c) => (n * 31 + (c.codePointAt(0) ?? 0)) % 997, 0) % 5;
    $: letter = (Array.from(name.trim())[0] ?? "?").toLocaleUpperCase();
</script>

<span
    class="badge tone-{tone}"
    class:round
    style="width:{size}px;height:{size}px;font-size:{Math.round(size / 2)}px"
    aria-hidden="true">{letter}</span
>

<style>
    .badge {
        display: inline-grid;
        place-items: center;
        flex: none;
        border-radius: 30%;
        font-weight: 800;
        line-height: 1;
        color: #fff;
        background: linear-gradient(135deg, #f97316, #f43f5e);
    }
    .round {
        border-radius: 50%;
    }
    .tone-1 {
        background: linear-gradient(135deg, #0ea5e9, #22d3ee);
    }
    .tone-2 {
        background: linear-gradient(135deg, #16a34a, #84cc16);
    }
    .tone-3 {
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .tone-4 {
        background: linear-gradient(135deg, #be185d, #f472b6);
    }
</style>
