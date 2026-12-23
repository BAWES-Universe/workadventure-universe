<script lang="ts">
    import { onMount } from "svelte";
    import { cleanUserName } from "@workadventure/shared-utils/src/String/cleanUserName";
    import { LL } from "../../../i18n/i18n-svelte";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { isUserNameTooLong, isUserNameValid, maxUserNameLength } from "../../Connection/LocalUserUtils";
    import { analyticsClient } from "../../Administration/AnalyticsClient";
    import { changeName } from "./saveChange";
    import YouFooter from "./YouFooter.svelte";

    export let done: () => void;
    export let phone: boolean;

    let name = gameManager.getPlayerName() ?? "";
    let saving = false;
    let error = "";
    let input: HTMLInputElement;

    // Not on a phone: the keyboard would cover the room before anything was asked for
    onMount(() => {
        if (!phone) input.focus();
    });

    async function save() {
        const next = cleanUserName(name);
        // The same rules as the name screen
        if (next === "") {
            error = $LL.you.name.empty();
            return;
        }
        if (isUserNameTooLong(next)) {
            error = $LL.you.name.tooLong();
            return;
        }
        if (!isUserNameValid(next)) {
            error = $LL.you.name.notValid();
            return;
        }
        saving = true;
        error = "";
        analyticsClient.validationName();
        const outcome = await changeName(next).catch((e) => {
            console.error(e);
            return "failed" as const;
        });
        saving = false;
        if (outcome === "saved") done();
        else error = outcome === "notShown" ? $LL.you.notShown() : $LL.you.name.failed();
    }
</script>

<form class="you-tab" autocomplete="off" on:submit|preventDefault={save}>
    <div class="you-body">
        <label class="grid gap-2.5 m-0">
            <span class="text-[15px] text-white">{$LL.you.name.question()}</span>
            <span class="u-join-field !rounded-full">
                <input
                    bind:this={input}
                    bind:value={name}
                    type="text"
                    name="display-name"
                    autocomplete="off"
                    data-1p-ignore
                    data-lpignore="true"
                    data-bwignore
                    data-form-type="other"
                    data-testid="youPanelNameInput"
                    maxlength={maxUserNameLength}
                    dir="auto"
                />
            </span>
        </label>
        <p class="u-join-hint !m-0">{$LL.you.name.hint()}</p>
    </div>
    <YouFooter {error} {saving} />
</form>
