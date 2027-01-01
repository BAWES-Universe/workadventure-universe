import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { catalog } from '../ai/pricing/priceCatalog';
import { priceCall } from '../ai/pricing/costing';
import { emptyUsage } from '../ai/pricing/types';

it('identifies a partial refresh separately from the full snapshot, including the baseline it kept', () => {
    const dir = mkdtempSync(join(tmpdir(), 'catalog-'));
    try {
        const script = join(dir, 'scripts/build-price-catalog.mjs');
        const output = join(dir, 'ai/pricing/catalog.json');
        const pkg = join(dir, 'node_modules/@opencode-ai/models');
        for (const path of ['scripts', 'ai/pricing', 'node_modules/@opencode-ai/models/dist']) mkdirSync(join(dir, path), { recursive: true });
        copyFileSync(join(__dirname, '../scripts/build-price-catalog.mjs'), script);
        const snapshot = JSON.parse(readFileSync(join(__dirname, '../ai/pricing/catalog.json'), 'utf8'));
        const update = snapshot.anthropicUpdate;
        const models = Object.fromEntries(update.models.map((id: string) => [id, {
            cost: snapshot.providers.anthropic.models[id], modalities: { output: ['text'] },
        }]));
        writeFileSync(join(pkg, 'package.json'), JSON.stringify({
            type: 'module', version: update.package.split('@').pop(), exports: { './snapshot': './dist/snapshot.js' },
        }));
        writeFileSync(join(pkg, 'dist/snapshot.js'), `export const generatedAt = ${JSON.stringify(update.generatedAt)};
            export const providers = ${JSON.stringify({ anthropic: { models } })};`);
        function build(...args: string[]) {
            execFileSync(process.execPath, [script, ...args], { cwd: dir });
            return JSON.parse(readFileSync(output, 'utf8'));
        }
        const full = build();
        writeFileSync(output, JSON.stringify(snapshot));
        const scoped = build('--claude-5-only');
        expect(scoped.version).not.toEqual(full.version);
        expect(scoped).toEqual(snapshot);
        expect(build('--claude-5-only')).toEqual(scoped);
        const config = { type: 'anthropic', endpoint: 'https://api.anthropic.com', model: update.models[0] };
        expect(priceCall({ config, at: new Date(), usage: { ...emptyUsage(), inputTokens: 1 } }).version).toBe(scoped.version);
        expect(catalog.version).toBe(scoped.version);
        delete snapshot.providers.openai;
        writeFileSync(output, JSON.stringify(snapshot));
        expect(build('--claude-5-only').version).not.toEqual(scoped.version);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
