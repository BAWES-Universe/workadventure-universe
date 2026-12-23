<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { cleanGuestName } from "@workadventure/shared-utils/src/Meet/meet";
    import LL from "../../i18n/i18n-svelte";
    import CallScreen from "./CallScreen.svelte";
    import { createGuestFlow } from "./GuestFlow";
    import type { MeetApi } from "./MeetApi";
    import { MeetRoom } from "./MeetRoom";
    import { avatarColour, avatarInitial, isolated } from "./avatar";
    import { IconCamera, IconMicrophoneOff, IconMicrophoneOn, IconPhone, IconVideoOff } from "@wa-icons";

    /**
     * The whole page of someone who got a link to a call: who invited them, a name, microphone and camera off, "Ask to
     * join", and then the call. No map, no account, no game.
     */
    export let code: string;
    export let api: MeetApi;
    export let storage: Pick<Storage, "getItem" | "setItem">;
    export let maxNameLength: number;
    export let makeRoom: (options: ConstructorParameters<typeof MeetRoom>[0]) => MeetRoom = (options) =>
        new MeetRoom(options);
    export let getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream> = (constraints) =>
        navigator.mediaDevices.getUserMedia(constraints);

    type Device = "off" | "on" | "blocked" | "missing";
    let mic: Device = "off";
    let cam: Device = "off";
    let name = "";
    let hideName = false;
    let meet: MeetRoom | undefined;

    const flow = createGuestFlow({
        api,
        code,
        storage,
        usePass: (pass) => {
            if (!meet) {
                meet = makeRoom({
                    microphone: mic === "on",
                    camera: cam === "on",
                    onDisconnected: () => flow.checkNow(),
                });
            }
            meet.use(pass).catch((error) => console.error(error));
        },
        epoch: () => meet?.epoch,
        hangUp: () => {
            meet?.close();
            meet = undefined;
        },
    });
    const state = flow.state;

    // Coming back after having been in: the microphone and camera stay off
    $: if ($state.screen === "waiting" && $state.returning) {
        mic = "off";
        cam = "off";
    }
    $: hostName = "hostName" in $state ? $state.hostName ?? "" : "";
    $: blockedDevice = mic === "blocked" ? "microphone" : cam === "blocked" ? "camera" : undefined;

    onMount(() => {
        flow.open().catch((error) => {
            console.warn("Could not open the link", error);
            failed = true;
        });
    });
    onDestroy(() => {
        flow.destroy();
        meet?.close();
    });

    let failed = false;

    // Asks the browser for the device, to say at once if it is blocked, and lets go of it: nothing is sent before the
    // host has let us in.
    async function tryDevice(constraints: MediaStreamConstraints): Promise<Device> {
        try {
            const stream = await getUserMedia(constraints);
            stream.getTracks().forEach((track) => track.stop());
            return "on";
        } catch (error) {
            const reason = (error as { name?: string }).name;
            return reason === "NotAllowedError" || reason === "SecurityError" ? "blocked" : "missing";
        }
    }

    function toggleMic() {
        if (mic === "on") {
            mic = "off";
            return;
        }
        tryDevice({ audio: true })
            .then((result) => {
                mic = result;
                if (result === "blocked") hideName = name.trim() !== "";
            })
            .catch((error) => console.error(error));
    }

    function toggleCam() {
        if (cam === "on") {
            cam = "off";
            return;
        }
        tryDevice({ video: true })
            .then((result) => {
                cam = result;
                if (result === "blocked") hideName = name.trim() !== "";
            })
            .catch((error) => console.error(error));
    }

    function join() {
        flow.askToJoin(name).catch((error) => console.error(error));
    }

    function words(device: "microphone" | "camera", value: Device): { title: string; line: string } {
        const isMic = device === "microphone";
        if (value === "blocked") {
            return { title: isMic ? $LL.meet.micBlocked() : $LL.meet.camBlocked(), line: $LL.meet.byBrowser() };
        }
        if (value === "missing") {
            return { title: isMic ? $LL.meet.micOff() : $LL.meet.camOff(), line: $LL.meet.notFound() };
        }
        if (value === "on") return { title: isMic ? $LL.meet.micOn() : $LL.meet.camOn(), line: $LL.meet.tapOff() };
        return { title: isMic ? $LL.meet.micOff() : $LL.meet.camOff(), line: $LL.meet.tapOn() };
    }
</script>

{#if $state.screen === "call" && meet}
    <CallScreen
        {meet}
        subtitle={$LL.meet.onlyHostLetsIn({ name: isolated(hostName) })}
        hangUpLabel={$LL.meet.leaveCall()}
        onHangUp={() => flow.leave()}
    />
{:else}
    <main class="meet-page">
        <p class="meet-brand" dir="ltr"><span aria-hidden="true" />UNIVERSE</p>

        {#if failed}
            <div class="meet-middle">
                <p class="meet-lead">{$LL.meet.failed()}</p>
            </div>
        {:else if $state.screen === "ended" || $state.screen === "declined" || $state.screen === "left" || $state.screen === "full"}
            <div class="meet-middle" data-testid="meetOver">
                <!-- A handset turned on its back: the call is put down -->
                <span class="meet-over-icon" aria-hidden="true">
                    <span class="meet-put-down"><IconPhone font-size="40" /></span>
                </span>
                {#if $state.screen === "ended"}
                    <h1>{$LL.meet.endedTitle()}</h1>
                    <p class="meet-lead">{$LL.meet.endedBody()}</p>
                    <p class="meet-lead">
                        {hostName ? $LL.meet.askForNew({ name: isolated(hostName) }) : $LL.meet.askSender()}
                    </p>
                {:else if $state.screen === "declined"}
                    <h1>{$LL.meet.declinedTitle({ name: isolated(hostName) })}</h1>
                    <p class="meet-lead">{$LL.meet.declinedBody()}</p>
                {:else if $state.screen === "left"}
                    <h1>{$LL.meet.leftTitle()}</h1>
                    <p class="meet-lead">{$LL.meet.leftBody({ name: isolated(hostName) })}</p>
                {:else}
                    <h1>{$LL.meet.fullTitle()}</h1>
                    <p class="meet-lead">{$LL.meet.fullBody()}</p>
                {/if}
            </div>
            {#if $state.screen === "left" || $state.screen === "full" || ($state.screen === "declined" && $state.canAskAgain)}
                <button
                    type="button"
                    class="meet-secondary"
                    data-testid="meetAskAgain"
                    on:click={() => flow.askAgain()}
                >
                    {$LL.meet.askAgain()}
                </button>
            {/if}
        {:else if $state.screen === "loading"}
            <div class="meet-middle"><p class="meet-lead">{$LL.meet.connecting()}</p></div>
        {:else}
            <span class="meet-host" style="background:{avatarColour(hostName)}" aria-hidden="true">
                {avatarInitial(hostName)}
            </span>
            <h1>{$LL.meet.invitedYou({ name: isolated(hostName) })}</h1>
            <p class="meet-lead">{$LL.meet.justACall()}</p>

            {#if $state.screen === "waiting"}
                <div class="meet-panel" role="status" data-testid="meetWaiting">
                    <p class="meet-panel-title">{$LL.meet.waitingFor({ name: isolated(hostName) })}</p>
                    {#if $state.returning}
                        <p>{$LL.meet.leftSoAgain({ name: isolated(hostName) })}</p>
                        <p>{$LL.meet.staysOff()}</p>
                    {:else}
                        <p>{$LL.meet.letsYouIn({ name: isolated(hostName) })}</p>
                    {/if}
                </div>
                <div class="meet-grow" />
                <button type="button" class="meet-secondary" data-testid="meetLeave" on:click={() => flow.leave()}>
                    {$LL.meet.leave()}
                </button>
            {:else if $state.screen === "form"}
                <form class="meet-form" on:submit|preventDefault={join}>
                    {#if !(blockedDevice && hideName)}
                        <label class="meet-label">
                            {$LL.meet.yourName()}
                            <input
                                type="text"
                                bind:value={name}
                                maxlength={maxNameLength}
                                autocomplete="name"
                                dir="auto"
                                data-testid="meetName"
                            />
                        </label>
                    {/if}
                    <div class="meet-devices">
                        <button
                            type="button"
                            class="meet-device"
                            class:meet-blocked={mic === "blocked"}
                            class:meet-on={mic === "on"}
                            aria-pressed={mic === "on"}
                            data-testid="meetPreMic"
                            on:click={toggleMic}
                        >
                            <span class="meet-device-icon" aria-hidden="true">
                                {#if mic === "on"}<IconMicrophoneOn font-size="20" />{:else}<IconMicrophoneOff
                                        font-size="20"
                                    />{/if}
                            </span>
                            <strong>{words("microphone", mic).title}</strong>
                            <small>{words("microphone", mic).line}</small>
                        </button>
                        <button
                            type="button"
                            class="meet-device"
                            class:meet-blocked={cam === "blocked"}
                            class:meet-on={cam === "on"}
                            aria-pressed={cam === "on"}
                            data-testid="meetPreCamera"
                            on:click={toggleCam}
                        >
                            <span class="meet-device-icon" aria-hidden="true">
                                {#if cam === "on"}<IconCamera font-size="20" />{:else}<IconVideoOff
                                        font-size="20"
                                    />{/if}
                            </span>
                            <strong>{words("camera", cam).title}</strong>
                            <small>{words("camera", cam).line}</small>
                        </button>
                    </div>

                    {#if blockedDevice}
                        <div class="meet-panel meet-panel-start" role="alert" data-testid="meetBlocked">
                            <p class="meet-panel-title">
                                {blockedDevice === "microphone" ? $LL.meet.yourMicBlocked() : $LL.meet.yourCamBlocked()}
                            </p>
                            <p>
                                {blockedDevice === "microphone" ? $LL.meet.micBlockedHelp() : $LL.meet.camBlockedHelp()}
                            </p>
                        </div>
                        <button
                            type="button"
                            class="meet-secondary"
                            data-testid="meetTryAgain"
                            on:click={blockedDevice === "microphone" ? toggleMic : toggleCam}
                        >
                            {$LL.meet.tryAgain()}
                        </button>
                    {/if}

                    <div class="meet-grow" />
                    {#if $state.failed || $state.tooMany}
                        <p class="meet-error" role="alert">
                            {$state.tooMany ? $LL.meet.tooMany() : $LL.meet.failed()}
                        </p>
                    {/if}
                    <button
                        type="submit"
                        class="meet-ask"
                        disabled={$state.busy || !cleanGuestName(name, maxNameLength)}
                        data-testid="meetAsk"
                    >
                        {mic === "blocked" ? $LL.meet.joinListen() : $LL.meet.askToJoin()}
                    </button>
                    {#if !blockedDevice}
                        <p class="meet-foot">{$LL.meet.letsYouIn({ name: isolated(hostName) })}</p>
                    {/if}
                </form>
            {/if}
        {/if}
    </main>
{/if}

<style>
    .meet-page {
        display: flex;
        box-sizing: border-box;
        width: 100%;
        max-width: 440px;
        min-height: 100vh;
        min-height: 100dvh;
        margin: 0 auto;
        flex-direction: column;
        align-items: stretch;
        gap: 10px;
        padding: max(20px, env(safe-area-inset-top)) 20px max(20px, env(safe-area-inset-bottom));
        color: #14121e;
        text-align: center;
    }
    .meet-page button,
    .meet-page input {
        margin: 0;
        font: inherit;
    }
    .meet-page button {
        cursor: pointer;
    }
    .meet-page button:focus-visible,
    .meet-page input:focus-visible {
        outline: 2px solid #4156f6;
        outline-offset: 2px;
    }
    .meet-brand {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 0 0 24px;
        align-self: flex-start;
        font-size: 13px;
        font-weight: 700;
        letter-spacing: 0.16em;
    }
    :global([dir="rtl"]) .meet-brand {
        align-self: flex-end;
    }
    .meet-brand span {
        width: 14px;
        height: 14px;
        background: linear-gradient(135deg, #ff8a3d, #f0443c);
        transform: skewX(-12deg);
    }
    .meet-host {
        display: inline-flex;
        width: 80px;
        height: 80px;
        align-self: center;
        align-items: center;
        justify-content: center;
        border-radius: 999px;
        color: #fff;
        font-size: 32px;
        font-weight: 700;
    }
    .meet-put-down {
        display: inline-flex;
        transform: rotate(135deg);
    }
    h1 {
        margin: 12px 0 0;
        overflow-wrap: anywhere;
        font-family: "Space Grotesk", "Inter", system-ui, sans-serif;
        font-size: 25px;
        font-weight: 700;
        line-height: 1.25;
        text-wrap: balance;
    }
    .meet-lead {
        margin: 0;
        font-size: 15px;
        color: #5a566b;
    }
    .meet-middle {
        display: flex;
        flex: 1;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 6px;
    }
    .meet-over-icon {
        display: inline-flex;
        width: 96px;
        height: 96px;
        align-items: center;
        justify-content: center;
        border-radius: 999px;
        background: #e3e1ec;
        color: #5a566b;
    }
    .meet-form {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 12px;
        margin-top: 10px;
    }
    .meet-label {
        display: flex;
        flex-direction: column;
        gap: 6px;
        text-align: start;
        font-size: 13px;
        font-weight: 700;
    }
    .meet-label input {
        box-sizing: border-box;
        width: 100%;
        height: 48px;
        padding: 0 14px;
        border: 1px solid #d9d6e4;
        border-radius: 14px;
        background: #fff;
        color: #14121e;
        font-size: 16px;
        font-weight: 400;
    }
    .meet-devices {
        display: flex;
        gap: 12px;
    }
    .meet-device {
        display: flex;
        flex: 1;
        flex-direction: column;
        align-items: center;
        gap: 2px;
        padding: 12px 8px;
        border: 1px solid #d9d6e4;
        border-radius: 14px;
        background: #fff;
        color: #14121e;
    }
    .meet-device strong {
        font-size: 14px;
    }
    .meet-device small {
        font-size: 12px;
        color: #5a566b;
    }
    .meet-device-icon {
        display: inline-flex;
        width: 40px;
        height: 40px;
        margin-bottom: 4px;
        align-items: center;
        justify-content: center;
        border-radius: 999px;
        background: #ebe9f2;
    }
    .meet-on .meet-device-icon {
        background: #4156f6;
        color: #fff;
    }
    .meet-device.meet-blocked {
        border-color: #c8304a;
    }
    .meet-blocked .meet-device-icon {
        background: #fde6ea;
        color: #c8304a;
    }
    .meet-panel {
        margin-top: 14px;
        padding: 18px;
        border-radius: 16px;
        background: #fff;
        font-size: 15px;
        color: #5a566b;
    }
    .meet-form .meet-panel {
        margin-top: 0;
    }
    .meet-panel-start {
        text-align: start;
        color: #14121e;
    }
    .meet-panel p {
        margin: 0;
    }
    .meet-panel .meet-panel-title {
        margin-bottom: 4px;
        font-weight: 700;
        color: #14121e;
    }
    .meet-grow {
        flex: 1;
    }
    .meet-ask,
    .meet-secondary {
        min-height: 52px;
        border: 0;
        border-radius: 999px;
        font-weight: 700;
    }
    .meet-ask {
        background: linear-gradient(90deg, #8629fc, #4156f6);
        color: #fff;
    }
    .meet-ask:disabled {
        opacity: 0.5;
        cursor: default;
    }
    .meet-secondary {
        background: #e3e1ec;
        color: #14121e;
    }
    .meet-foot {
        margin: 0;
        font-size: 12px;
        color: #5a566b;
    }
    .meet-error {
        margin: 0;
        font-size: 13px;
        color: #c8304a;
    }
</style>
