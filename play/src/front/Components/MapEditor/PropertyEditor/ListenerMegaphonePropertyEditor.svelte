<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import type { ListenerMegaphonePropertyData } from "@workadventure/map-editor";
    import { SpeakerMegaphonePropertyData } from "@workadventure/map-editor";
    import { MediaLinkManager } from "@workadventure/shared-utils";
    import { LL } from "../../../../i18n/i18n-svelte";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import Select from "../../Input/Select.svelte";
    import { IconEar } from "../../Icons";
    import Input from "../../Input/Input.svelte";
    import { connectionManager } from "../../../Connection/ConnectionManager";
    import PanelSwitch from "./PanelSwitch.svelte";
    import PropertyEditorBase from "./PropertyEditorBase.svelte";

    export let property: ListenerMegaphonePropertyData;

    // Maps made before the switch have no value for it: raised hands are on there (#1625).
    let raiseHandEnabled: boolean;
    $: raiseHandEnabled = property.raiseHandEnabled ?? true;
    // Off when missing: the audience only listens (#1624).
    let allowTalking: boolean;
    $: allowTalking = property.allowTalking ?? false;

    const dispatch = createEventDispatcher<{
        change: undefined;
        close: undefined;
    }>();

    function onValueChange() {
        dispatch("change");
    }
    function getSpeakerZoneNames() {
        let areasName = new Map<string, string>();
        gameManager
            .getCurrentGameScene()
            .getGameMap()
            .getGameMapAreas()
            ?.getAreas()
            .forEach((area) => {
                const speakerMegaphonePropertyRaw = area.properties?.find(
                    (property) => property.type === "speakerMegaphone"
                );
                if (speakerMegaphonePropertyRaw) {
                    const speakerMegaphoneProperty =
                        SpeakerMegaphonePropertyData.safeParse(speakerMegaphonePropertyRaw);
                    if (speakerMegaphoneProperty.success) {
                        areasName.set(area.id, speakerMegaphoneProperty.data.name);
                    }
                }
            });
        return areasName;
    }
    // Read again with each new copy of the setting.
    $: stages = property ? getSpeakerZoneNames() : new Map<string, string>();

    let linkError = false;
    async function verifyMediaLink() {
        linkError = false;
        if (!property.waitingLink) {
            onValueChange();
            return;
        }
        try {
            const mediaLink = new MediaLinkManager(property.waitingLink);
            const embedLink = await mediaLink.getEmbedLink({
                klaxoonId: connectionManager.klaxoonToolClientId,
                excalidrawDomains: connectionManager.excalidrawToolDomains,
            });
            if (property.waitingLink != embedLink) property.waitingLink = embedLink;
        } catch {
            linkError = true;
        } finally {
            onValueChange();
        }
    }
</script>

<PropertyEditorBase
    on:close={() => {
        dispatch("close");
    }}
>
    <span slot="header" class="flex justify-center items-center">
        <IconEar font-size="18" class="mr-2" />
        {$LL.mapEditor.properties.listenerMegaphone.label()}
    </span>
    <span slot="content">
        {#if stages.size > 0}
            <p class="talk-help pairing-note" data-testid="audience-pairing-note">
                {$LL.mapEditor.properties.listenerMegaphone.pairingNote()}
            </p>
            <Select
                id="speakerZoneSelector"
                label={$LL.mapEditor.properties.listenerMegaphone.nameLabel()}
                bind:value={property.speakerZoneName}
                onChange={onValueChange}
            >
                {#each [...stages] as [id, speakerZoneName] (id)}
                    <option value={id}>{speakerZoneName}</option>
                {/each}
            </Select>
        {:else}
            <p class="no-stage" role="status" data-testid="audience-no-stage">
                {$LL.mapEditor.properties.listenerMegaphone.noStage()}
            </p>
            <Select
                id="speakerZoneSelector"
                label={$LL.mapEditor.properties.listenerMegaphone.nameLabel()}
                value=""
                options={[{ value: "", label: $LL.mapEditor.properties.listenerMegaphone.noStageOption() }]}
                disabled
            />
        {/if}
        <Input
            id="waitingWebLink"
            type="text"
            label={$LL.mapEditor.properties.listenerMegaphone.waitingMediaLinkLabel()}
            placeholder={$LL.mapEditor.properties.listenerMegaphone.waitingMediaLinkPlaceholder()}
            bind:value={property.waitingLink}
            onChange={verifyMediaLink}
        />
        <p class="talk-help" data-testid="waitingLink-hint">
            {$LL.mapEditor.properties.listenerMegaphone.waitingMediaLinkHint()}
        </p>
        {#if linkError}
            <p data-testid="applicationLinkError" class="text-xs text-red-500 p-0 m-0 h-fit w-full">
                {$LL.mapEditor.properties.listenerMegaphone.waitingMedialLinkError()}
            </p>
            <p data-testid="applicationLinkError" class="text-xs text-red-500 p-0 m-0 h-fit w-full">
                {$LL.mapEditor.properties.listenerMegaphone.waitingMedialLinkHelp()}
            </p>
        {/if}
        <PanelSwitch
            id="chatEnabled"
            label={$LL.mapEditor.properties.chatEnabled()}
            bind:value={property.chatEnabled}
            onChange={onValueChange}
        />
        <p class="talk-help" data-testid="chatShared-note">
            {$LL.mapEditor.properties.listenerMegaphone.chatShared()}
        </p>
        <PanelSwitch
            id="allowTalking"
            label={$LL.mapEditor.properties.listenerMegaphone.allowTalking()}
            bind:value={allowTalking}
            onChange={() => {
                property.allowTalking = allowTalking;
                onValueChange();
            }}
        />
        <p class="talk-help" data-testid="allowTalking-help">
            {$LL.mapEditor.properties.listenerMegaphone.allowTalkingHelp()}
        </p>
        <PanelSwitch
            id="raiseHandEnabled"
            label={$LL.mapEditor.properties.listenerMegaphone.raiseHandEnabled()}
            bind:value={raiseHandEnabled}
            onChange={() => {
                property.raiseHandEnabled = raiseHandEnabled;
                onValueChange();
            }}
        />
    </span>
</PropertyEditorBase>

<style>
    .talk-help {
        margin: -6px 0 0;
        font-size: 0.8125rem;
        line-height: 1.45;
        color: rgba(255, 255, 255, 0.6);
    }
    .pairing-note {
        margin: 0;
    }
    .no-stage {
        margin: 0;
        padding: 10px 12px;
        border: 1px solid rgba(251, 191, 36, 0.4);
        border-radius: 12px;
        background: rgba(251, 191, 36, 0.1);
        font-size: 0.875rem;
        line-height: 1.45;
    }
</style>
