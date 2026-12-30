/**
 * The bot server is started with `ts-node --transpile-only`: CommonJS, each import loading where it is written. Vitest hoists
 * imports, so a constant that uses one declared further down passes every other test and stops the server from starting.
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const bots = join(__dirname, '..');

const loadAsProductionDoes = `
const ts = require('typescript');
const fs = require('fs');
require.extensions['.ts'] = (module, filename) => {
    const options = { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true, resolveJsonModule: true };
    module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: options, fileName: filename }).outputText, filename);
};
require('./ai/AIService.ts');
process.stdout.write('loaded');
process.exit(0);
`;

describe('the bot server as it is started', () => {
    it('loads the AI service', () => {
        const out = execFileSync(process.execPath, ['-e', loadAsProductionDoes], { cwd: bots, encoding: 'utf8', stdio: 'pipe' });
        expect(out.endsWith('loaded')).toBe(true);
    }, 120_000);
});
