import { describe, expect, it } from 'vitest';
import {
    RefusalRuns,
    RESERVE_MS,
    failReasonOf,
    hasWayOut,
    isRefusal,
    modelNameOf,
    providerLabelOf,
    reasonLine,
    UNKNOWN_PROVIDER,
    type KeyFailReason,
} from '../ai/keyRefusal';
import { refusalReason } from '../ai/replyProblem';
import { keyRefusedContent, KEY_REFUSED_KEY, BOT_STATUS_KEY } from '../matrix/BotStatusNotes';

describe('failReasonOf: the status of a failed reply on a person\'s own key, as a fixed reason (key-refused message)', () => {
    it.each([
        [401, 'key_turned_down'],
        [403, 'request_blocked'],
        [402, 'out_of_credit'],
        [404, 'model_not_found'],
        [400, 'model_refused'],
        [409, 'model_refused'],
        [422, 'model_refused'],
        [408, 'busy'],
        [429, 'busy'],
        [500, 'busy'],
        [503, 'busy'],
    ])('%s is %s', (status, reason) => {
        expect(failReasonOf(status)).toBe(reason);
    });

    it.each([
        'Parallel tool calls are not supported.',
        'This model does not support tools. Remove reasoning_effort.',
        'This model does not support tools. Use /v1/responses.',
        'This model does not support tools. Check the schema.',
        'This model does not support tools. Remove tool_choice.',
        'Invalid schema for function tools',
        'This model does not support tools with reasoning_effort.',
        'Tool calls are not supported in streaming mode.',
        'The parameter parallel_tool_calls is not supported.',
        'Function tools with reasoning_effort are not supported in /v1/chat/completions. Use /v1/responses.',
    ])('keeps other tool errors distinct from a model without tools (%s)', message => {
        expect(failReasonOf(400, refusalReason(message))).toBe('model_refused');
    });

    it('keeps other statuses and the owner actions for an explicit refusal', () => {
        const refusal = refusalReason('Tools are not supported by this model.');
        expect(failReasonOf(400, refusal)).toBe('model_no_tools');
        expect(failReasonOf(401, refusal)).toBe('key_turned_down');
        expect(failReasonOf(429, refusal)).toBe('busy');
        expect(failReasonOf(503, refusal)).toBe('busy');
        expect(isRefusal('model_no_tools')).toBe(true);
        expect(hasWayOut('model_no_tools')).toBe(true);
    });

    it('no status at all means nothing came back from the provider: busy', () => {
        expect(failReasonOf(undefined)).toBe('busy');
    });

    it('413 has none: the plain note stays', () => {
        expect(failReasonOf(413)).toBeUndefined();
    });

    it('a client error whose refusal says the conversation is too long has none either; other refusals still say the model refused', () => {
        expect(failReasonOf(400, 'too long for the model')).toBeUndefined();
        expect(failReasonOf(422, 'too long for the model; fields: max_tokens')).toBeUndefined();
        expect(failReasonOf(400, 'too long for the model; fields: max_tokens; code context_length_exceeded')).toBeUndefined();
        expect(failReasonOf(400, 'a request field is refused')).toBe('model_refused');
        // Another kind next to it (or only the person's words echoed back) leaves it a refusal as before
        expect(failReasonOf(400, 'a request field is refused + too long for the model')).toBe('model_refused');
        expect(failReasonOf(400, 'too long for the model + key rejected')).toBe('model_refused');
        expect(failReasonOf(400, "too long for the model + blocked by the provider's policy; fields: tools")).toBe('model_refused');
        expect(failReasonOf(400)).toBe('model_refused');
        // It changes nothing for the statuses that say something else
        expect(failReasonOf(429, 'too long for the model')).toBe('busy');
    });

    it('says the same thing as Orbit about what counts as the key being turned down or the model refusing', () => {
        // Orbit's judgeFailedReply: 401 rejected, 402 and 403 checked first, 404 model: these are about the key. Other 4xx but 408/413/429 count nothing: the model refused.
        for (const status of [401, 402, 403, 404]) expect(isRefusal(failReasonOf(status) as KeyFailReason)).toBe(false);
        expect(isRefusal(failReasonOf(400) as KeyFailReason)).toBe(true);
    });
});

describe('the way out', () => {
    it('is offered for the reasons the owner can fix', () => {
        expect(['key_turned_down', 'request_blocked', 'out_of_credit', 'model_not_found', 'model_refused'].every((r) => hasWayOut(r as KeyFailReason))).toBe(true);
        expect(hasWayOut('busy')).toBe(false);
        expect(hasWayOut('cut_off')).toBe(false);
    });
});

describe('the words', () => {
    it('are the mock\'s', () => {
        expect(reasonLine('key_turned_down', 'OpenAI')).toBe('Your key was turned down. Add it again, or use Universe AI.');
        expect(reasonLine('request_blocked', 'OpenAI')).toBe('OpenAI blocked this request. If it keeps happening, check your key or pick another model.');
        expect(reasonLine('out_of_credit', 'OpenAI')).toBe('Your OpenAI account is out of credit.');
        expect(reasonLine('model_not_found', 'OpenAI')).toBe("OpenAI doesn't have this model for your key. Pick another.");
        expect(reasonLine('model_refused', 'OpenAI')).toBe("This model can't run a Brick yet. Pick another, or use Universe AI.");
        expect(reasonLine('model_no_tools', 'OpenAI')).toBe("This model can't use tools. Pick another model.");
        expect(reasonLine('busy', 'OpenAI')).toBe('OpenAI is busy. Try again in a minute.');
        expect(reasonLine('cut_off', 'OpenAI')).toBe('The reply was cut off. Send it again, or ask for a shorter answer.');
    });

    it('name no provider that is not in the list', () => {
        expect(providerLabelOf('openai')).toBe('OpenAI');
        expect(providerLabelOf('my-gateway')).toBe(UNKNOWN_PROVIDER);
        expect(providerLabelOf(undefined)).toBe(UNKNOWN_PROVIDER);
        expect(providerLabelOf('constructor')).toBe(UNKNOWN_PROVIDER);
        expect(reasonLine('busy', UNKNOWN_PROVIDER)).toBe('Your AI provider is busy. Try again in a minute.');
    });

    it('show a model name only when it is a plain name', () => {
        expect(modelNameOf('gpt-6.2-sol')).toBe('gpt-6.2-sol');
        expect(modelNameOf('openai/gpt-5')).toBe('openai/gpt-5');
        expect(modelNameOf('https://x.example/model')).toBe('');
        expect(modelNameOf('a<script>')).toBe('');
        expect(modelNameOf('x'.repeat(200))).toBe('');
        expect(modelNameOf(undefined)).toBe('');
    });
});

describe('RefusalRuns', () => {
    it('tells at the third refusal in a row, and once it is known to have reached the owner, never again', () => {
        const runs = new RefusalRuns();
        expect([1, 2, 3].map(() => runs.note('k', 'refused'))).toEqual([false, false, true]);
        runs.told('k');
        expect([1, 2].map(() => runs.note('k', 'refused'))).toEqual([false, false]);
    });

    it('keeps the notice owed while it did not reach the owner: the next refusal asks for it again', () => {
        const runs = new RefusalRuns();
        // Each notice that did not go is let go, so the next refusal is asked to send it again
        expect([1, 2, 3, 4, 5].map(() => { const now = runs.note('k', 'refused'); if (now) runs.release('k'); return now; })).toEqual([false, false, true, true, true]);
        runs.told('k');
        expect(runs.note('k', 'refused')).toBe(false);
        // A reply that worked starts it over, told or not
        runs.note('k', 'worked');
        expect([1, 2, 3].map(() => runs.note('k', 'refused'))).toEqual([false, false, true]);
    });

    it('reserves the notice while it is being sent: a second chat refusing at the same moment is not asked to send it too, until it is let go or the wait lapses', () => {
        const runs = new RefusalRuns();
        runs.note('k', 'refused', 0);
        runs.note('k', 'refused', 0);
        expect(runs.note('k', 'refused', 0)).toBe(true);
        expect(runs.note('k', 'refused', 1000)).toBe(false);
        runs.release('k');
        expect(runs.note('k', 'refused', 2000)).toBe(true);
        // A chat that never answers does not keep the owner from ever being told
        expect(runs.note('k', 'refused', 2000 + RESERVE_MS - 1)).toBe(false);
        expect(runs.note('k', 'refused', 2000 + RESERVE_MS)).toBe(true);
    });

    it('ignores an acknowledgement for a run that has been replaced: a reply worked and refusals began again meanwhile', () => {
        const runs = new RefusalRuns();
        for (let i = 0; i < 3; i++) runs.note('k', 'refused');
        const old = runs.runOf('k');
        runs.note('k', 'worked');
        for (let i = 0; i < 3; i++) runs.note('k', 'refused');
        expect(runs.runOf('k')).not.toBe(old);
        runs.told('k', old);
        runs.release('k', old);
        // The old send's release did not let go of the new run's reservation, and its told did not mark the new run told
        expect(runs.note('k', 'refused')).toBe(false);
        runs.release('k', runs.runOf('k'));
        expect(runs.note('k', 'refused')).toBe(true);
        runs.told('k', runs.runOf('k'));
        expect(runs.note('k', 'refused')).toBe(false);
    });

    it('lets go of a hold only for the send that took it: a release carrying another hold, or one for a hold already let go, leaves the present hold alone', () => {
        const runs = new RefusalRuns();
        runs.note('k', 'refused', 0);
        runs.note('k', 'refused', 0);
        expect(runs.note('k', 'refused', 0)).toBe(true);
        const first = runs.holdOf('k');
        runs.release('k', runs.runOf('k'), first);
        // Another send takes the hold now; the first one's late release must not free it
        expect(runs.note('k', 'refused', 1)).toBe(true);
        const second = runs.holdOf('k');
        expect(second).not.toBe(first);
        runs.release('k', runs.runOf('k'), first);
        expect(runs.note('k', 'refused', 2)).toBe(false);
        runs.release('k', runs.runOf('k'), second);
        expect(runs.note('k', 'refused', 3)).toBe(true);
    });

    it('renews the hold of the send that has it, so a slow chat does not lapse it under that send; a lapsed hold another took cannot be renewed', () => {
        const runs = new RefusalRuns();
        runs.note('k', 'refused', 0);
        runs.note('k', 'refused', 0);
        expect(runs.note('k', 'refused', 0)).toBe(true);
        const run = runs.runOf('k');
        const first = runs.holdOf('k');
        // Renewed late in the wait: the hold now runs from there
        expect(runs.renew('k', run, first, RESERVE_MS - 1)).toBe(true);
        expect(runs.note('k', 'refused', RESERVE_MS + 5)).toBe(false);
        // Not renewed: it lapses, another send takes it, and the first can neither renew nor go on
        expect(runs.note('k', 'refused', 2 * RESERVE_MS)).toBe(true);
        expect(runs.renew('k', run, first, 2 * RESERVE_MS + 1)).toBe(false);
        // A notice already told, or a hold that was let go, is not renewed either
        runs.release('k', run, runs.holdOf('k'));
        expect(runs.renew('k', run, runs.holdOf('k'))).toBe(false);
        runs.told('k', run);
        expect(runs.renew('k', run, first)).toBe(false);
    });

    it('starts again after a reply that worked', () => {
        const runs = new RefusalRuns();
        runs.note('k', 'refused');
        runs.note('k', 'refused');
        runs.note('k', 'worked');
        expect([1, 2, 3].map(() => runs.note('k', 'refused'))).toEqual([false, false, true]);
    });

    it('is not moved by a failure that is not the model refusing, and keeps keys apart', () => {
        const runs = new RefusalRuns();
        runs.note('k', 'refused');
        runs.note('k', 'other');
        runs.note('other-key', 'refused');
        runs.note('k', 'refused');
        expect(runs.note('k', 'refused')).toBe(true);
        expect(runs.note('', 'refused')).toBe(false);
    });
});

describe('keyRefusedContent', () => {
    const card = { reason: 'model_refused' as const, provider: 'OpenAI', model: 'gpt-6.2-sol' };

    it('carries the reason, the provider, the model and whether there are buttons, and plain words for a game that does not draw it', () => {
        const content = keyRefusedContent({ kind: 'reply', ...card }) as any;
        expect(content.msgtype).toBe('m.notice');
        expect(content[KEY_REFUSED_KEY]).toEqual({ kind: 'reply', ...card, wayOut: true });
        expect(content.body).toContain("Couldn't answer: this model can't run a Brick yet");
        expect(content.body).toContain('OpenAI turned this request down for gpt-6.2-sol on your key. Sending it again won\'t help.');
        // Also a status note, so the chat knows the Brick had trouble
        expect(content[BOT_STATUS_KEY]).toMatchObject({ state: 'trouble' });
        expect(content.body).not.toContain('Send it again in a minute');
    });

    it('puts the switch-model instruction in the Matrix notice for clients without a card', () => {
        const content = keyRefusedContent({ ...card, kind: 'notice', reason: 'model_no_tools' });
        expect(content.msgtype).toBe('m.notice');
        expect(content.body).toBe(
            "Your OpenAI key's model refused 3 replies. This model can't use tools. Pick another model."
        );
        expect(content[KEY_REFUSED_KEY]).toMatchObject({ kind: 'notice', reason: 'model_no_tools', wayOut: true });
        expect(content[BOT_STATUS_KEY]).toBeUndefined();
    });

    it('the notice says it once and is not a status note', () => {
        const content = keyRefusedContent({ kind: 'notice', ...card }) as any;
        expect(content[KEY_REFUSED_KEY].kind).toBe('notice');
        expect(content.body).toContain("Your OpenAI key's model refused 3 replies");
        expect(content[BOT_STATUS_KEY]).toBeUndefined();
    });

    it('carries nothing from the chat or the provider', () => {
        const content = keyRefusedContent({ kind: 'reply', reason: 'busy', provider: 'OpenAI', model: '' }) as any;
        expect(Object.keys(content[KEY_REFUSED_KEY]).sort()).toEqual(['kind', 'model', 'provider', 'reason', 'wayOut']);
        expect(content[KEY_REFUSED_KEY].wayOut).toBe(false);
    });
});
