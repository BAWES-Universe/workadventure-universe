<script lang="ts">
    const paths = {
        back: "m15 6-6 6 6 6",
        share: "M9 11l6-4M9 13l6 4M9 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 19a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
        message: "M21 11a9 8 0 0 1-9 8 10 9 0 0 1-4-.8L3 20l1.4-5A9 8 0 1 1 21 11Z",
        pin: "M12 22s8-7 8-13a8 8 0 1 0-16 0c0 6 8 13 8 13ZM15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
        heart: "M11.5 20 3 11C-1 6 6 0 11 5l1 1 1-1c5-5 12 1 8 6L13 20h-1.5ZM12 6 9 9a2 2 0 0 0 3 3l2-2 4 4M6 14l1-1m1 3 1-1m1 3 1-1",
        dots: "M5 12h.01M12 12h.01M19 12h.01",
        check: "m4 12 5 5L20 6",
        lock: "M7 10V7a5 5 0 0 1 10 0v3M5 10h14v11H5zM12 14v3",
        people: "M3 20v-1a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v1M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M17 4a4 4 0 0 1 0 7m1 4q3 1 3 5",
        hide: "M3 3l18 18M9 5q7-2 13 7l-3 4M6 7 2 12q5 9 13 6M9 10a3 3 0 0 0 4 4",
        show: "M2 12Q12-3 22 12 12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
        close: "M6 6l12 12M6 18 18 6",
        brick: "M6 7h12q2 0 2 2v9q0 2-2 2H6q-2 0-2-2V9q0-2 2-2ZM12 7V3H9M8 12v2m8-2v2M2 11v5m20-5v5",
        skill: "M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6m-6 4h4",
        file: "M6 3h8l5 5v13H6zM14 3v6h5M9 13h6m-6 4h4",
    };
    export let icon: keyof typeof paths;
    export let size = 19;
</script>

<svg
    aria-hidden="true"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width={icon === "dots" ? 3.5 : 1.7}
    stroke-linejoin="round"
    stroke-linecap="round"
>
    <path d={paths[icon]} />
</svg>
