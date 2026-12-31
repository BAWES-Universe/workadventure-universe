<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import { SpeakerMegaphonePropertyData } from "@workadventure/map-editor";
    import { areaSpaceName } from "@workadventure/shared-utils/src/Space/areaSpaceName";
    import { LL } from "../../../../i18n/i18n-svelte";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import Input from "../../Input/Input.svelte";
    import { IconMicrophone } from "../../Icons";
    import PanelSwitch from "./PanelSwitch.svelte";
    import PropertyEditorBase from "./PropertyEditorBase.svelte";

    export let property: SpeakerMegaphonePropertyData;

    // Off when missing: the speakers only see each other (#1623).
    let seeAttendees = property.seeAttendees ?? false;

    const dispatch = createEventDispatcher<{
        change: undefined;
        close: undefined;
        /** Turn this area into an Audience of the Stage in that area. */
        makeAudience: string;
    }>();

    // A Stage still under the name we gave it, on a map that has a Stage already, was most likely meant to be that
    // Stage's seats. Not offered once an Audience points here: that one would lose its Stage.
    function otherStage(): { areaId: string; name: string } | undefined {
        if (!/^MySpeakerZone\d+$/.test(savedName)) return undefined;
        const areas = [
            ...(gameManager.tryGetCurrentGameScene()?.getGameMap().getGameMapAreas()?.getAreas().values() ?? []),
        ];
        const ownArea = areas.find((area) => area.properties.some((candidate) => candidate.id === property.id));
        const pointedAt = areas.some((area) =>
            area.properties.some(
                (candidate) => candidate.type === "listenerMegaphone" && candidate.speakerZoneName === ownArea?.id
            )
        );
        if (!ownArea || pointedAt) return undefined;
        for (const area of areas) {
            if (area.id === ownArea.id) continue;
            const stage = area.properties.find((candidate) => candidate.type === "speakerMegaphone");
            if (stage?.type === "speakerMegaphone") return { areaId: area.id, name: stage.name };
        }
        return undefined;
    }
    // Read again when the saved name changes.
    $: existing = savedName === undefined ? undefined : otherStage();
    // The sentence around the Stage's name, so the name can stand out wherever the language puts it.
    $: existingSentence = $LL.mapEditor.properties.speakerMegaphone.otherStage({ name: "\u0000" }).split("\u0000");

    // The name is kept as typed: it is what players see on the Stage chat and in the Audience's Stage list. The
    // voice and chat space is named from a safe form of it (areaSpaceName), so spaces, capitals and Arabic are fine.
    let savedName = property.name;
    let nameError: string | null = null;

    // The area panel hands in a fresh copy of the property after every change to the area (a save, an undo, another
    // editor's change): that copy holds the saved name, and a refused name it replaced is dropped.
    let shownProperty = property;
    $: if (property !== shownProperty) {
        shownProperty = property;
        savedName = property.name;
        nameError = null;
        // The switch shows the copy's setting too (an undo, another editor turning it off)
        seeAttendees = property.seeAttendees ?? false;
    }

    // Two Stages of a room with names that only differ by capitals or spaces read the same to players, and
    // names that end up with the same space would share one voice and chat: both count as taken.
    function compact(name: string): string {
        return name.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
    }

    function takenBy(name: string): string | undefined {
        const wanted = compact(name);
        const wantedSpace = areaSpaceName(name, "");
        for (const area of gameManager.tryGetCurrentGameScene()?.getGameMap().getGameMapAreas()?.getAreas().values() ??
            []) {
            const raw = area.properties?.find((candidate) => candidate.type === "speakerMegaphone");
            if (!raw) continue;
            const parsed = SpeakerMegaphonePropertyData.safeParse(raw);
            if (!parsed.success || parsed.data.id === property.id) continue;
            const other = parsed.data.name;
            if (compact(other) === wanted || areaSpaceName(other, "") === wantedSpace) return other;
        }
        return undefined;
    }

    function onNameChange() {
        property.name = property.name.trim();
        if (property.name === "") {
            nameError = $LL.mapEditor.properties.speakerMegaphone.nameEmpty();
            return;
        }
        const existing = takenBy(property.name);
        if (existing !== undefined) {
            nameError = $LL.mapEditor.properties.speakerMegaphone.nameTaken({ name: existing });
            return;
        }
        nameError = null;
        savedName = property.name;
        dispatch("change");
    }

    function onSwitchChange() {
        // A name that was refused is not saved along with a switch.
        if (nameError !== null) {
            property.name = savedName;
            nameError = null;
        }
        dispatch("change");
    }
</script>

<PropertyEditorBase
    on:close={() => {
        dispatch("close");
    }}
>
    <span slot="header" class="flex justify-center items-center">
        <IconMicrophone font-size="18" class="mr-2" />
        {$LL.mapEditor.properties.speakerMegaphone.label()}
    </span>
    <span slot="content">
        {#if existing}
            {@const stage = existing}
            <div class="other-stage" role="status" data-testid="speaker-other-stage">
                <p>
                    {existingSentence[0]}<strong><bdi>{stage.name}</bdi></strong>{existingSentence[1] ?? ""}
                    <br />
                    {$LL.mapEditor.properties.speakerMegaphone.watchIt()}
                </p>
                <button
                    type="button"
                    class="u-cta rounded-full px-5 min-h-11 text-sm font-bold"
                    data-testid="speaker-make-audience"
                    on:click={() => dispatch("makeAudience", stage.areaId)}
                >
                    {$LL.mapEditor.properties.speakerMegaphone.makeAudience()}
                </button>
            </div>
        {/if}
        <p class="see-help pairing-note" data-testid="stage-pairing-note">
            {$LL.mapEditor.properties.speakerMegaphone.pairingNote()}
        </p>
        <div class="value-input">
            <Input
                id="tabLink"
                type="text"
                label={$LL.mapEditor.properties.speakerMegaphone.nameLabel()}
                placeholder={$LL.mapEditor.properties.speakerMegaphone.namePlaceholder()}
                status={nameError ? "error" : ""}
                errorHelperText={nameError}
                bind:value={property.name}
                onChange={onNameChange}
            />
        </div>
        <PanelSwitch
            id="chatEnabled"
            label={$LL.mapEditor.properties.chatEnabled()}
            bind:value={property.chatEnabled}
            onChange={onSwitchChange}
        />
        <PanelSwitch
            id="seeAttendees"
            label={$LL.mapEditor.properties.speakerMegaphone.seeAttendees()}
            bind:value={seeAttendees}
            onChange={() => {
                property.seeAttendees = seeAttendees;
                onSwitchChange();
            }}
        />
        <p class="see-help" data-testid="seeAttendees-help">
            {$LL.mapEditor.properties.speakerMegaphone.seeAttendeesHelp()}
        </p>
    </span>
</PropertyEditorBase>

<style>
    .see-help {
        margin: -6px 0 0;
        font-size: 0.8125rem;
        line-height: 1.45;
        color: rgba(255, 255, 255, 0.6);
    }
    .pairing-note {
        margin: 0;
    }
    .other-stage {
        padding: 10px 12px;
        border: 1px solid rgba(251, 191, 36, 0.4);
        border-radius: 12px;
        background: rgba(251, 191, 36, 0.1);
        font-size: 0.875rem;
        line-height: 1.45;
    }
    .other-stage p {
        margin: 0 0 8px;
    }
</style>
