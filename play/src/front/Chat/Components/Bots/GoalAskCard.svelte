<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import type { BotAsk, BotAskTap } from "../../Bots/BotAsk";
    import type { GoalAskNote } from "../../Bots/GoalAsk";
    import { myGoalsList, parseGoalItems } from "../../Bricks/BrickGoals";
    import { ownCard } from "../../Bricks/BrickHello";
    import { closeBrickCard, closedBrickCards } from "../../Bricks/ClosedBrickCards";
    import BotAskCard from "./BotAskCard.svelte";

    /**
     * A goal's one question as a card under the message that asks it (mock of 13 Nov): Close it, Keep going or Change it.
     * Close it and Keep going are the same taps the goal's own page has; Change it begins the message in this chat. It shows
     * only while Orbit still has the question open, so an old message never offers to answer again.
     */
    export let goalAsk: GoalAskNote;
    export let name: string;
    /** Kept when the person closes the card with X, so it stays closed. */
    export let cardKey: string;
    /** Begins the change message in this chat's box. */
    export let onChange: (words: string) => void;
    /** Whether the card waits for an answer now, for the hint in the message box. */
    export let waiting = false;
    export let compact = false;
    export let onOpen: () => void = () => undefined;

    type Choice = "close" | "keep" | "change";
    let open = false;
    let answered: Choice | undefined;

    onMount(() => {
        read().catch((error) => console.warn("Could not read the goal a question is about", error));
        return () => {
            waiting = false;
        };
    });

    async function read() {
        const items = parseGoalItems(await botApiService.getBrickItems(goalAsk.botId), goalAsk.botId);
        const item = items.find((one) => one.id === goalAsk.itemId);
        open = item !== undefined && item.state === "on" && item.asking !== null;
    }

    function cardOf(picked: Choice | undefined): BotAsk {
        const g = $LL.chat.brick.goals;
        const { topic, ask } = goalAsk;
        let title: string;
        if (topic) title = ask === "unsure" ? g.cardTitleTopic({ topic }) : g.cardDateTitleTopic({ topic });
        else title = ask === "unsure" ? g.cardTitle() : g.cardDateTitle();
        const card = ownCard("brick.goal_ask", title, [
            { id: "close", label: g.askClose(), line: g.cardCloseLine() },
            { id: "keep", label: g.keepGoing(), line: g.cardKeepLine() },
            { id: "change", label: g.askChange(), line: g.cardChangeLine() },
        ]);
        // A title that names the goal needs no line under it
        const lines = topic ? [] : [{ text: goalAsk.words }];
        return picked ? { ...card, lines, revision: 1, answer: { picked: [picked] } } : { ...card, lines };
    }

    // Made again only when something about it changes: the card takes a new one as the answer to a tap
    $: card = $LL && cardOf(answered);
    $: closed = $closedBrickCards.has(cardKey);
    $: waiting = open && !closed && answered === undefined;

    async function tap(_card: BotAsk, tapped: BotAskTap): Promise<boolean> {
        if (tapped.action === "close") {
            closeBrickCard(cardKey);
            return true;
        }
        if (tapped.action !== "pick") return false;
        const choice = tapped.choices[0] as Choice;
        if (choice === "change") {
            onChange($LL.chat.brick.goals.changeAsk({ words: goalAsk.words }));
        } else {
            try {
                await botApiService.tapBrickItem(goalAsk.botId, goalAsk.itemId, choice === "close" ? "done" : "keep");
            } catch (error) {
                console.warn("Could not answer a goal's question", error);
                return false;
            }
            // The Goals and tasks row and page show the goal too
            myGoalsList.load().catch((error) => console.error(error));
        }
        answered = choice;
        return true;
    }
</script>

{#if open && !closed}
    <div data-testid="goalAskCard">
        <BotAskCard docked={answered === undefined} ask={card} botName={name} {compact} {onOpen} onTap={tap} />
        {#if answered === "keep"}
            <p class="kept bg-contrast rounded-md" role="status" data-testid="goalAskKept">
                {goalAsk.topic
                    ? $LL.chat.brick.goals.cardKeptTopic({ topic: goalAsk.topic })
                    : $LL.chat.brick.goals.cardKept()}
            </p>
        {/if}
    </div>
{/if}

<style>
    .kept {
        width: fit-content;
        max-width: 85%;
        margin: 4px 16px 12px;
        padding: 10px 12px;
        font-size: 14px;
        line-height: 1.5;
    }
</style>
