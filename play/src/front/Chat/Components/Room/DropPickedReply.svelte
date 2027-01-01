<script lang="ts">
    // Stands where a chat that cannot be written to has no message box. A message picked to reply to there could not be
    // answered, and would wait for the next chat's box instead: it is let go of at once.
    import { onDestroy } from "svelte";
    import { selectedChatMessageToReply } from "../../Stores/ChatStore";

    onDestroy(
        selectedChatMessageToReply.subscribe((picked) => {
            if (picked !== null) selectedChatMessageToReply.set(null);
        })
    );
</script>
