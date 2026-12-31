<script lang="ts">
    // A small round button inside a group (Edit route, Add, Change).
    export let testId: string | undefined = undefined;
    export let danger = false;
    export let disabled = false;
    // The 44px tap size, for a button that stands on its own line
    export let tall = false;
    export let go = false;
    // What is read out when the button's own words do not say of what ("Download" beside a file's name)
    export let ariaLabel: string | undefined = undefined;
</script>

<button
    type="button"
    class="bp-btn"
    class:danger
    class:tall
    class:go
    {disabled}
    aria-label={ariaLabel}
    data-testid={testId}
    on:click><slot /></button
>

<style>
    .bp-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        flex: none;
        height: 32px;
        margin: 0;
        padding: 0 12px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        color: #fff;
        white-space: nowrap;
        cursor: pointer;
    }
    .bp-btn.tall {
        height: 44px;
        padding: 0 16px;
    }
    .bp-btn.go {
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .bp-btn.danger {
        color: #ff8a7a;
    }
    .bp-btn:disabled {
        opacity: 0.5;
        cursor: default;
    }
    @media (hover: hover) {
        .bp-btn:not(:disabled):hover {
            background: rgba(255, 255, 255, 0.14);
        }
        .bp-btn.go:not(:disabled):hover {
            background: linear-gradient(135deg, #8629fc, #4156f6);
        }
        .bp-btn.danger:not(:disabled):hover {
            background: rgba(255, 112, 92, 0.16);
        }
    }
    .bp-btn:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
</style>
