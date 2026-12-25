<script lang="ts">
    /** A universe, small: the first letters of its name on its own colour. */
    export let id: string;
    export let name: string;

    $: letters = name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((word) => [...word][0] ?? "")
        .join("")
        .toLocaleUpperCase();
    // It keeps its colour everywhere.
    $: hue = [...id].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 360, 7);
</script>

<span
    class="uh-pic sq badge"
    style="background: linear-gradient(145deg, hsl({hue} 48% 44%), hsl({(hue + 30) % 360} 50% 30%))"
    aria-hidden="true">{letters}</span
>

<style>
    .badge {
        font-size: 16px;
    }
</style>
