<script lang="ts">
    import { get } from "svelte/store";
    import type { GameScene } from "../../Phaser/Game/GameScene";
    import { gameSceneStore } from "../../Stores/GameSceneStore";
    import FriendAvatar from "../Components/UserList/FriendAvatar.svelte";
    import { lookOfCaller } from "../Components/UserList/Ring";

    export let uuid: string;
    export let name: string;
    export let size = 44;
    let look: ReturnType<typeof lookOfCaller> = {};
    let version = 0;
    $: find(uuid, $gameSceneStore?.userProviderMerger);
    function find(id: string, merger: GameScene["userProviderMerger"] | undefined) {
        const request = ++version;
        look = {};
        if (!merger || !id) return;
        void merger
            .then((people) => {
                if (request === version) look = lookOfCaller(get(people.usersByRoomStore), id);
            })
            .catch(() => undefined);
    }
</script>

<div class="avatar" style:width={size + "px"} style:height={size + "px"} aria-hidden="true" title={name}>
    <div style:transform={`scale(${size / 44})`}>
        <FriendAvatar picture={look.picture} color={look.color ?? undefined} size="face" />
    </div>
</div>

<style>
    .avatar {
        flex: none;
        overflow: hidden;
        border-radius: inherit;
        image-rendering: pixelated;
    }
    .avatar > div {
        width: 44px;
        height: 44px;
        transform-origin: top left;
        direction: ltr;
    }
    .avatar:dir(rtl) > div {
        transform-origin: top right;
    }
</style>
