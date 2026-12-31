<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import "./saved.css";

    /* A sheet from the bottom on a phone; on a computer, a panel right under what opened it. */
    export let label: string;
    export let close: () => void;
    export let anchor: HTMLElement | undefined = undefined;

    function show(dialog: HTMLDialogElement) {
        if (dialog.showModal) dialog.showModal();
        else dialog.open = true;
        if (anchor && window.matchMedia?.("(min-width: 601px)").matches) {
            const box = anchor.getBoundingClientRect();
            dialog.classList.add("anchored");
            dialog.style.width = `${box.width}px`;
            dialog.style.left = `${box.left}px`;
            // A dialog is also held by `right`, which wins over `left` in Arabic
            dialog.style.right = "auto";
            // Never so low that the sheet's end is out of reach
            const top = Math.min(box.bottom + 10, window.innerHeight - dialog.offsetHeight - 12);
            dialog.style.top = `${Math.max(12, top)}px`;
        }
        // The floating window behind closes its front item on Escape
        const escape = (event: KeyboardEvent) => {
            if (event.key === "Escape") event.stopPropagation();
        };
        dialog.addEventListener("keydown", escape);
        return {
            destroy: () => {
                dialog.removeEventListener("keydown", escape);
                dialog.close?.();
            },
        };
    }
</script>

<!-- svelte-ignore a11y-click-events-have-key-events -- Escape closes a modal dialog by itself. -->
<!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
<dialog
    class="saved-gallery sheet ph-no-capture"
    dir={$locale.startsWith("ar") ? "rtl" : "ltr"}
    aria-label={label}
    use:show
    on:close={close}
    on:click={(event) => event.target === event.currentTarget && close()}
>
    <div class="inside">
        <span class="grab" aria-hidden="true" />
        <slot />
    </div>
</dialog>

<style>
    .sheet {
        box-sizing: border-box;
        width: min(100%, 480px);
        max-width: 100vw;
        max-height: 85vh;
        margin: auto auto 0;
        padding: 0;
        overflow-y: auto;
        border: 1px solid #ffffff1f;
        border-radius: 26px 26px 0 0;
        background: #1a1726;
        color: #fff;
    }
    .sheet:global(.anchored) {
        position: fixed;
        margin: 0;
        border-radius: 20px;
    }
    .sheet::backdrop {
        background: #05040bb3;
    }
    .inside {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 14px;
        padding: 10px 20px 22px;
    }
    .grab {
        width: 40px;
        height: 4px;
        border-radius: 4px;
        background: #ffffff3d;
        justify-self: center;
    }
    .sheet:global(.anchored) .grab {
        display: none;
    }
    .sheet:global(.anchored) .inside {
        padding-top: 20px;
    }
</style>
