/**
 * How long a Brick's answers are: a setting of the Brick (`behaviorConfig.answerLength`), changed on its page.
 *
 * `short`: the answer first, in one to three sentences, more only when asked for. Anything else, a Brick that never had the setting
 * included, answers as it did before the setting existed. New Bricks are made with `short` (Orbit).
 *
 * It is words to the model and nothing else: no answer is ever cut or capped here, so a warning, a price or a question for the
 * person's yes can't be trimmed away.
 */
export function answersShort(config: unknown): boolean {
    return !!config && typeof config === 'object' && (config as { answerLength?: unknown }).answerLength === 'short';
}

/** Fixed text, the same for every message of one Brick, so the cached prefix of its prompt still holds (see systemPrompt.ts). */
export const SHORT_ANSWERS_RULE = `\n\n**HOW LONG YOU ANSWER (set for you):**
- Answer first, in one to three short plain sentences, then stop. No praise for the question, no repeating it back, no background or lists they did not ask for.
- Give more only when they ask for more ("tell me more", "why", "all of them", "the details"), and then only about what they asked.
- When what they asked for is itself long (a draft, a list, code, steps to follow), give all of it, with nothing added around it.
- Never leave out or trim a warning, a price or cost, what would be sent, changed or deleted, or a question asking for their yes. Add the sentences these need.
- When your own instructions at the top say how long or how detailed to answer, follow them instead of this.`;
