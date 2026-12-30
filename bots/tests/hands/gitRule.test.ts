import { describe, expect, it } from 'vitest';
import { GIT_RULE, HANDS_RULES } from '../../ai/hands/tools';

describe('git on the computer', () => {
    it('is in the rules the Brick works by', () => {
        expect(HANDS_RULES).toContain(GIT_RULE);
        expect(GIT_RULE).toContain('git clone https://github.com/OWNER/REPO');
        expect(GIT_RULE).toContain('python3 ~/.universe/open-pr OWNER/REPO BRANCH');
        expect(GIT_RULE).toContain('say that address and the branch name in your last reply');
        expect(GIT_RULE).toMatch(/force push.*refused/);
    });
});
