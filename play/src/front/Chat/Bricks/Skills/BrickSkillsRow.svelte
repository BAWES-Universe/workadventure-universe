<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import PageGroup from "../../../external-modules/bots/components/page/PageGroup.svelte";
    import { brickSkills, loadSkills } from "./BrickSkillStore";
    import { IconBulb } from "@wa-icons";

    /** "Skills" on a Brick's page (approved item 21), after Memory: how many are on. A tap opens the Brick's Skills screen. */
    export let botId: string;
    export let name: string;
    export let onOpen: () => void;

    $: stored = $brickSkills.get(botId);
    $: brief =
        stored && stored !== "failed"
            ? $LL.chat.brick.skills.onBrick({ name, count: stored.skills.filter((skill) => skill.on).length })
            : "";

    onMount(() => {
        void loadSkills(botId);
    });
</script>

<PageGroup id="skills" icon={IconBulb} title={$LL.chat.brick.skills.title()} {brief} link onToggle={onOpen} />
