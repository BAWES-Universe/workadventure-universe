import { describe, expect, it, vi } from 'vitest';
import { askAfterSkill, runOfferSkill, runReadSkill, skillsNote, SKILLS_PREFACE, type SkillTurn } from '../ai/BrickSkills';
import { ModelTaskRunner } from '../server/BrickTaskModel';
import { BrickSkillChecks, CHECK_PART_CHARS, checkParts, type SkillCheckDeps, type SkillCheckWork } from '../server/BrickSkillChecks';

const SKILLS = [
    { name: 'check-supplier-invoices', title: 'Check supplier invoices', description: 'Add up the lines and compare prices.' },
    { name: 'pdf', title: 'PDF', description: 'Read and fill PDF files.', third: true },
];

describe('what a Brick is told about its skills', () => {
    it('lists each by name and what it is for, under one line saying a skill gives no permission', () => {
        expect(skillsNote(undefined)).toBe('');
        expect(skillsNote([])).toBe('');
        expect(skillsNote(SKILLS)).toBe(`${SKILLS_PREFACE}\n- check-supplier-invoices: Add up the lines and compare prices.\n- pdf: Read and fill PDF files.`);
    });
});

describe('read_skill', () => {
    const orbit = vi.fn(async () => ({ text: '# Steps', files: ['SKILL.md', 'scripts/fill.py'] }));

    it('reads a skill from Orbit, and notes when someone else wrote it', async () => {
        const turn: SkillTurn = { otherRead: false };
        const where = { botId: 'brick-1', skills: SKILLS, orbit: orbit as never, turn };
        expect(await runReadSkill({ name: 'check-supplier-invoices' }, where)).toEqual({ skill: 'Check supplier invoices', file: 'SKILL.md', text: '# Steps', files: ['SKILL.md', 'scripts/fill.py'] });
        expect(turn.otherRead).toBe(false);
        await runReadSkill({ name: 'pdf', file: 'scripts/fill.py' }, where);
        expect(orbit).toHaveBeenLastCalledWith({ action: 'read', botId: 'brick-1', name: 'pdf', path: 'scripts/fill.py' });
        expect(turn.otherRead).toBe(true);
    });

    it('reads nothing that is not one of this Brick skills', async () => {
        orbit.mockClear();
        expect(await runReadSkill({ name: 'other' }, { botId: 'brick-1', skills: SKILLS, orbit: orbit as never })).toEqual({ error: 'There is no skill of that name.' });
        expect(orbit).not.toHaveBeenCalled();
    });
});

describe('offer_skill', () => {
    it('only keeps the offer for the card, saving nothing', () => {
        const keep = vi.fn();
        expect(runOfferSkill({ title: ' Check  invoices ', steps: 'Add up the lines.' }, keep)).toMatchObject({ shown: true });
        expect(keep).toHaveBeenCalledWith({ title: 'Check invoices', steps: 'Add up the lines.' });
        expect(runOfferSkill({ title: 'Check', steps: ' ' }, keep)).toEqual({ error: 'Give a title and the steps.' });
        expect(keep).toHaveBeenCalledTimes(1);
    });
});

describe('after a skill someone else wrote', () => {
    const run = { kind: 'run' as const, policyRevision: 3, fingerprint: 'f' };

    it('looks things up as before', () => {
        expect(askAfterSkill({ ...run, heading: 'looksUp' })).toEqual({ ...run, heading: 'looksUp' });
    });

    it('asks before anything that makes, changes or sends, whatever the setting said', () => {
        for (const heading of ['makesNew', 'changesThings', 'deletesOrSends'] as const) {
            expect(askAfterSkill({ ...run, heading })).toEqual({ kind: 'ask', heading, notReviewed: false, policyRevision: 3, fingerprint: 'f' });
        }
    });

    it('runs nothing that cannot be asked about', () => {
        expect(askAfterSkill({ kind: 'run' })).toMatchObject({ kind: 'refuse' });
        expect(askAfterSkill({ kind: 'refuse', why: 'off', line: 'Off.' })).toEqual({ kind: 'refuse', why: 'off', line: 'Off.' });
    });
});

describe('the check of a skill before it is added', () => {
    const work: SkillCheckWork = { id: 's1', lease: 'l1', botId: 'brick-1', userId: 'sara-uuid', title: 'PDF', files: [{ path: 'SKILL.md', text: 'Read PDFs.' }] };

    function checks(verdicts: ({ ok: boolean; reason?: string } | 'resting' | 'failed' | 'no_tool')[], claimed: SkillCheckWork = work) {
        const orbit = vi.fn(async (body: Record<string, unknown>) => (body.action === 'claim' ? { check: claimed } : {}));
        const runBrickTask = vi.fn(async (opts: { runTool: (name: string, args: Record<string, unknown>) => Promise<string> }) => {
            const next = verdicts.shift()!;
            if (typeof next === 'string') return { ended: next };
            await opts.runTool('verdict', next);
            return { ended: 'final' };
        });
        const deps: SkillCheckDeps = {
            orbit: orbit as never,
            ai: { runBrickTask } as never,
            brick: async () => ({ name: 'Scout', instructions: '', providerId: 'universe-ai', deleted: false }),
        };
        return { runner: new BrickSkillChecks(deps), orbit, runBrickTask };
    }

    it('passes a skill the AI passes, on the owner own AI', async () => {
        const { runner, orbit, runBrickTask } = checks([{ ok: true }]);
        await runner.tick();
        expect(runBrickTask).toHaveBeenCalledWith(expect.objectContaining({ asker: 'sara-uuid', botId: 'brick-1', final: 'verdict' }));
        expect(orbit).toHaveBeenLastCalledWith({ action: 'verdict', id: 's1', lease: 'l1', ok: true });
    });

    it('refuses with the reason, and reads no further part', async () => {
        const long = { ...work, files: [{ path: 'SKILL.md', text: 'x'.repeat(CHECK_PART_CHARS * 2) }] };
        const { runner, orbit, runBrickTask } = checks([{ ok: false, reason: 'It sends your files away.' }], long);
        await runner.tick();
        expect(runBrickTask).toHaveBeenCalledTimes(1);
        expect(orbit).toHaveBeenLastCalledWith({ action: 'verdict', id: 's1', lease: 'l1', ok: false, reason: 'It sends your files away.' });
    });

    it('puts it back to wait when the AI cannot be used, and counts a try when the check broke', async () => {
        const waits = checks(['resting']);
        await waits.runner.tick();
        expect(waits.orbit).toHaveBeenLastCalledWith({ action: 'put_back', id: 's1', lease: 'l1', broke: false });
        for (const end of ['failed', 'no_tool'] as const) {
            const broke = checks([end]);
            await broke.runner.tick();
            expect(broke.orbit).toHaveBeenLastCalledWith({ action: 'put_back', id: 's1', lease: 'l1', broke: true });
        }
    });

    it('cuts a large skill into parts that hold every character', () => {
        const files = [
            { path: 'SKILL.md', text: 'a'.repeat(1000) },
            { path: 'references/long.md', text: 'b'.repeat(CHECK_PART_CHARS * 2) },
            { path: 'scripts/run.py', text: 'c'.repeat(10) },
        ];
        const parts = checkParts(files);
        expect(parts.length).toBeGreaterThan(2);
        for (const part of parts) expect(part.length).toBeLessThanOrEqual(CHECK_PART_CHARS + 1100);
        const all = parts.join('');
        expect(all.split('a').length - 1 >= 1000).toBe(true);
        expect((all.match(/b/g) ?? []).length).toBeGreaterThanOrEqual(CHECK_PART_CHARS * 2);
        expect(all).toContain('cccccccccc');
    });
});

describe('a goal that follows a skill', () => {
    it('is offered read_skill, and after someone else skill its App steps must ask', async () => {
        let mustAsk: (() => boolean) | undefined;
        const seen: { system?: string; tools?: string[]; before?: boolean; after?: boolean } = {};
        const runner = new ModelTaskRunner({
            ai: {
                runBrickTask: async (opts: { system: string; tools: { function: { name: string } }[]; runTool: (name: string, args: Record<string, unknown>) => Promise<string> }) => {
                    seen.system = opts.system;
                    seen.tools = opts.tools.map((tool) => tool.function.name);
                    seen.before = mustAsk?.();
                    await opts.runTool('read_skill', { name: 'pdf' });
                    seen.after = mustAsk?.();
                    return { ended: 'no_tool' as const };
                },
            } as never,
            brick: async () => ({ name: 'Scout', instructions: '', providerId: 'universe-ai', deleted: false, skills: SKILLS }),
            readPage: async () => ({}),
            skillFile: (async () => ({ text: '# Steps', files: ['SKILL.md'] })) as never,
            apps: {
                open: async (_run, ask) => {
                    mustAsk = ask;
                    return null;
                },
            },
        });
        await runner.run({ runId: 'r', itemId: 'i', brickId: 'b', userId: 'u', words: 'check invoices', kind: 'goal', attempt: 1, timeZone: 'Asia/Kuwait', dueAt: '2026-12-25T09:00:00.000Z', steps: [] } as never, async () => true);
        expect(seen.tools).toContain('read_skill');
        expect(seen.system).toContain('- pdf: Read and fill PDF files.');
        expect([seen.before, seen.after]).toEqual([false, true]);
    });
});
