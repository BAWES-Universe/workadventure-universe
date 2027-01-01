<script lang="ts">
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { friendNoticeStore } from "../../../Chat/Components/UserList/FriendActions";
    import { friendMenuAction } from "../../../Chat/Components/UserList/FriendMenuAction";
    import { friendsEnabledStore, friendsStore, relationshipsStore } from "../../../Chat/Stores/FriendsStore";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import { IconMessage } from "@wa-icons";

    /** Message and Add friend on someone's page. Only for a signed-in person, on a page that is not their own. */
    export let person: string;
    export let name: string;

    $: w = savedWords($locale);
    $: relationship = $relationshipsStore.get(person) ?? "none";
    // Removing a friend is not offered on a page: it stays in the friends list
    $: friend =
        $friendsEnabledStore && relationship !== "friends"
            ? friendMenuAction(relationship, person, name, $LL)
            : undefined;
    // Their chat: from your friends list, or from their avatar when it is on this map
    $: chat =
        ($friendsStore.status === "signedOut"
            ? undefined
            : $friendsStore.list?.friends.find((one) => one.uuid === person)?.chatId) ||
        gameManager.tryGetCurrentGameScene()?.getRemotePlayersRepository().getPlayerByUuid(person)?.chatID;
    const blocked = (value: string) => value === "blocked_by_me" || value === "blocked_by_them";

    function message(chatId: string) {
        void import("../../../Chat/Utils")
            .then(({ openDirectChatRoom }) => openDirectChatRoom(chatId))
            .catch((error) => console.error(error));
    }
</script>

{#if !blocked(relationship) && (chat || friend)}
    <div class="people">
        {#if chat}
            <button type="button" class="primary pill" data-testid="messagePerson" on:click={() => message(chat ?? "")}>
                <IconMessage font-size="17" />{w.message}
            </button>
        {/if}
        {#if friend}
            <button type="button" class="pill" data-testid="friendPerson" on:click={friend.act}>
                <svelte:component this={friend.icon} font-size="17" />{friend.label}
            </button>
        {/if}
    </div>
{/if}

<!-- A refusal is said here too: the friends list, which otherwise says it, may not be on screen -->
{#if $friendNoticeStore}
    <p class="notice" role="alert">{$friendNoticeStore}</p>
{/if}

<style>
    .notice {
        font-size: 13px;
        color: var(--mute);
    }
    .people {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 9px;
    }
    button {
        display: inline-flex;
        align-items: center;
        gap: 7px;
    }
    .people button.pill {
        border-radius: 30px;
    }
</style>
