<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import { isUserNameValid } from "../../../Connection/LocalUserUtils";
    import { MAX_USERNAME_LENGTH } from "../../../Enum/EnvironmentVariable";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import { changeName } from "../../../Home/Looks";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import HomeSheet from "../HomeSheet.svelte";

    /** What you are called. */

    const before = gameManager.getPlayerName() ?? "";
    let name = before;
    let busy = false;
    let failed = false;
    let field: HTMLInputElement;

    $: words = $LL.home.looks;
    $: wanted = name.trim();
    $: ready = isUserNameValid(wanted) && !busy;

    onMount(() => {
        field.focus({ preventScroll: true });
        field.select();
    });

    async function save() {
        if (!ready) return;
        if (wanted === before) {
            homeSheetStore.back();
            return;
        }
        busy = true;
        failed = false;
        try {
            await changeName(wanted);
        } catch (error) {
            console.error("Could not change the name", error);
            failed = true;
        } finally {
            busy = false;
        }
    }
</script>

<HomeSheet label={words.yourName()} title={words.yourName()}>
    <form class="uh-foot" on:submit|preventDefault={save}>
        <label class="uh-fld">
            <input
                type="text"
                autocomplete="off"
                enterkeyhint="done"
                maxlength={MAX_USERNAME_LENGTH}
                aria-label={words.yourName()}
                data-testid="nameField"
                bind:value={name}
                bind:this={field}
            />
            <span class="uh-mut count" aria-hidden="true">{name.length}/{MAX_USERNAME_LENGTH}</span>
        </label>
        <p class="uh-mut" class:uh-bad={failed} role={failed ? "alert" : undefined}>
            {failed ? words.notSaved() : words.nameHint()}
        </p>
        <button type="submit" class="uh-cta" disabled={!ready} aria-busy={busy} data-testid="nameSave">
            {#if busy}<span class="uh-spin" />{/if}{words.save()}
        </button>
    </form>
</HomeSheet>

<style>
    form {
        padding-top: 0;
    }
    .count {
        flex: none;
        font-size: 13px;
    }
    p {
        font-size: 13.5px;
    }
</style>
