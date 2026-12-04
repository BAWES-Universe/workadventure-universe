<script lang="ts">
    /** The small pill at the end of an App's row: how it connects, or where it stands. The tone only colours it. */
    export let label: string;
    export let tone: "plain" | "ok" | "key" | "none" | "muted" | "asked" | "warn" = "plain";
    export let testId: string | undefined = undefined;
</script>

<span class="ab {tone}" data-testid={testId}>{label}</span>

<style>
    .ab {
        flex: none;
        padding: 5px 10px;
        border-radius: 999px;
        font-size: 12px;
        line-height: 1.2;
        white-space: nowrap;
        background: #241f33;
        color: #cbbcff;
    }
    .ok {
        background: #173326;
        color: #7ee2a8;
    }
    .key,
    .warn {
        background: #2a2418;
        color: #f0c97a;
    }
    .none {
        background: #1d2a33;
        color: #8fd3f5;
    }
    .muted {
        background: #26232f;
        color: #d6d0e6;
    }
    .asked {
        background: #1a2a22;
        color: #7ee2a8;
    }
</style>
