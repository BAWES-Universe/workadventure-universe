import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AIService } from '../ai/AIService';
import { SPREADSHEET_CUT_OFF_MESSAGE, takeSheetParts, waitingSheetParts } from '../ai/SpreadsheetTools';
import * as words from '../ai/SpreadsheetWords';
import { MCPConnector } from '../mcp/MCPConnector';
import { FileParser, type LoadedFiles } from '../services/FileParser';
import { PoolRefusal } from '../services/filereading/ParserPool';
import { openToolGate } from './helpers/openToolGate';
import { workbook } from './helpers/sheets';

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));
const uploadAttachmentWithLink = vi.hoisted(() => vi.fn());
vi.mock('../matrix/uploadAttachment', () => ({ uploadAttachmentWithLink, uploadAttachment: vi.fn() }));

/**
 * The spreadsheet tools in the bot server (#2200 steps 4 and 5): who may use the file, what is sent and to whom, what the model is
 * told to say, and that a set sent in part is finished without sending a file twice. All data is made up.
 */

const SOURCE = 'https://cdn.example.test/orders.xlsx?X-Amz-Signature=abc';
const orders = workbook([{ name: 'Orders', rows: [['Project ID', 'Item'], ['P1', 'Desk'], ['P2', 'Chair'], ['P3', 'Lamp']] }]);

let uploads = 0;
let source = orders;

beforeEach(() => {
    vi.stubEnv('UPLOADER_URL', 'http://uploader.test');
    vi.stubEnv('BOT_SERVICE_TOKEN', 'token');
    vi.spyOn(MCPConnector, 'discoverToolsWithMapping').mockResolvedValue({ tools: [], toolServerMap: new Map() } as never);
    uploads = 0;
    source = orders;
    uploadAttachmentWithLink.mockReset();
    uploadAttachmentWithLink.mockImplementation(async () => ({ location: `https://files.example.test/made-${(uploads += 1)}.xlsx` }));
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

function orbit(fileName = 'Orders.xlsx') {
    return {
        isConfigured: () => true,
        getBotFile: vi.fn(async () => ({ file: { ref: 'f7', name: fileName, mimeType: '', kind: 'file', store: { url: SOURCE } }, hidden: false })),
    };
}

function botClient(overrides: Record<string, unknown> = {}) {
    return {
        isInSpace: vi.fn(() => true),
        getPersonForArtifacts: vi.fn(() => ({ signedIn: true, identifier: 'uuid-1', name: 'Sample Person' })),
        markStored: vi.fn(),
        sendFile: vi.fn(async (..._args: unknown[]) => undefined),
        ...overrides,
    };
}

function person(extra: Record<string, unknown> = {}) {
    return { userUuid: 'uuid-9', playerName: 'Alice', dmRoomId: '!dm:matrix.test', pendingMedia: [] as unknown[], conversationHistory: [] as Array<{ sender: string; timestamp: number }>, ...extra };
}

function service(memory: object = person()) {
    const ai = openToolGate(new AIService(null!, null!, ''));
    (ai as unknown as { conversationMemory: unknown }).conversationMemory = { getMemory: () => memory };
    // Orbit keeps this bot's files, which is when the file tools are there at all
    (ai as unknown as { orbitKeepsFiles: boolean }).orbitKeepsFiles = true;
    return ai;
}

const loaded = (): LoadedFiles => new Map([[SOURCE, { bytes: source.slice().buffer as ArrayBuffer, type: '' }]]);

let calls = 0;
const call = (name: string, args: Record<string, unknown>) => ({ id: `t${(calls += 1)}`, name, arguments: JSON.stringify({ id: 'f7', ...args }) });
const splitCall = () => call('copy_spreadsheet', { split: { column: 'Project ID' } });
const editCall = (values_only?: boolean) => call('edit_spreadsheet_copy', { changes: [{ cell: 'B2', type: 'text', value: 'Sofa' }], ...(values_only ? { values_only } : {}) });

type Result = Record<string, any>;

function direct(ai: AIService, tool: ReturnType<typeof call>, admin = orbit(), cutOff = false): Promise<Result> {
    return FileParser.withLoadedFiles(loaded(), async () => {
        const [out] = await ai['executeToolCalls']([tool], undefined, admin as never, undefined, 'uuid-9', 'matrix-dm', 'bot1', -3, undefined, undefined, cutOff, undefined, undefined, undefined, false, false, false, undefined, 'dm');
        return out.result as Result;
    });
}

function bubble(ai: AIService, tool: ReturnType<typeof call>, client = botClient(), admin = orbit(), present?: string[]): Promise<Result> {
    return FileParser.withLoadedFiles(loaded(), async () => {
        const [out] = await ai['executeToolCalls']([tool], client as never, admin as never, undefined, 'uuid-1', 'bubble-1', 'bot1', 7, undefined, undefined, false, undefined, undefined, present);
        return out.result as Result;
    });
}

const sentNames = (client: ReturnType<typeof botClient>) => client.sendFile.mock.calls.map((args) => args[2]);
const NAMES = ['Orders - P1.xlsx', 'Orders - P2.xlsx', 'Orders - P3.xlsx'];

describe('the agreed sentences', () => {
    const facts = { links: 3, savedFormulas: 0, notCarried: [], hiddenTabsLeftOut: 0 };

    it('are said word for word', () => {
        expect(words.splitDone(3, { ...facts, column: 'Project ID' }).en).toBe('I made 3 project files. Every row appears once under its project ID, and all link addresses match the original.');
        expect(words.askColumn(['Project ID', 'Client ID']).en).toBe('Should I split by Project ID or Client ID?');
        expect(words.editDone({ ...facts, changed: [{ tab: 'Orders', cell: 'B7' }, { tab: 'Orders', cell: 'D12' }] }).en).toBe(
            'I changed B7 and D12 on Orders and checked that nothing else changed. Your original is unchanged.'
        );
        expect(words.editRefused(['colours', 'dropdowns'], true).en).toBe('I can’t change this one without losing its colours and dropdowns. I can make a copy with just the values instead. Want that?');
        expect(words.declinedLine([{ reason: 'mismatch', tab: 'March' }], ['January'], []).en).toBe(
            'I couldn’t check March, so I haven’t sent the copy. I can do the other tabs on their own.'
        );
    });

    it('keep each left-to-right file name in one piece inside the Arabic sentence', () => {
        expect(words.partsWaiting(3, ['a.xlsx'], ['Sales - P-2.xlsx', 'Sales - P-3.xlsx']).ar).toContain('\u2068Sales\u00A0-\u00A0P-2.xlsx\u2069، \u2068Sales\u00A0-\u00A0P-3.xlsx\u2069.');
    });
});

describe('offering the tools', () => {
    it('is offered with make_file in a bubble and in a direct message, and not without somewhere to put the file', async () => {
        const ai = service();
        const names = async (client: unknown, channel: 'world' | 'dm') =>
            (await ai['buildTools']('bot1', client as never, orbit() as never, channel)).tools.map((tool: { function: { name: string } }) => tool.function.name);
        for (const [client, channel] of [[botClient(), 'world'], [undefined, 'dm']] as const) {
            expect(await names(client, channel)).toEqual(expect.arrayContaining(['copy_spreadsheet', 'edit_spreadsheet_copy']));
        }
        vi.stubEnv('UPLOADER_URL', '');
        expect(await names(botClient(), 'world')).not.toContain('copy_spreadsheet');
        expect(await names(undefined, 'dm')).not.toContain('edit_spreadsheet_copy');
    });
});

describe('in a bubble', () => {
    it('sends each part for the person who asked, and the model is given the exact sentence to say', async () => {
        const client = botClient();
        const ai = service({});
        const result = await bubble(ai, splitCall(), client);
        expect(sentNames(client)).toEqual(NAMES);
        expect(client.sendFile.mock.calls[0].slice(3, 6)).toEqual([7, expect.stringContaining('spreadsheetml'), 7]);
        expect(result.say.en).toBe('I made 3 project files. Every row appears once under its project ID.');
        const told = ai['formatToolResult']({ id: 't', name: 'copy_spreadsheet', result } as never, 'bot1');
        expect(told).toContain(result.say.en);
        expect(told).toContain(result.say.ar);
        expect(told).toContain('"Orders - P1.xlsx" (sent): "Orders": 2 rows with data');
        expect(told).not.toContain('https://');
        expect(ai.madeFor('https://files.example.test/made-1.xlsx')).toEqual({ with: 'copy_spreadsheet', prompt: null });
    });

    it('sends nothing more once someone joins, and nothing at all once the person may not use the file', async () => {
        let joined = false;
        const client = botClient({ othersWith: vi.fn(() => (joined ? ['uuid-sara', 'uuid-omar'] : ['uuid-sara'])), sendFile: vi.fn(async () => void (joined = true)) });
        const result = await bubble(service({}), splitCall(), client, orbit(), ['uuid-sara']);
        expect(sentNames(client)).toEqual(NAMES.slice(0, 1));
        expect(result.stopped).toBe('joined');
        expect(result.say.en).toContain(words.NOTHING_SENT.joined.en);

        for (const lose of [async () => Promise.reject(new Error('no')), async () => ({ file: { ref: 'f7', name: 'Orders.xlsx', store: { url: 'https://cdn.example.test/other.xlsx' } } })]) {
            const admin = orbit();
            const real = admin.getBotFile.getMockImplementation()!;
            // The first look finds it; every later one does not
            admin.getBotFile.mockImplementationOnce(real).mockImplementation(lose as never);
            const here = botClient();
            const refused = await bubble(service({}), splitCall(), here, admin);
            expect(here.sendFile).not.toHaveBeenCalled();
            expect(uploadAttachmentWithLink).toHaveBeenCalledTimes(1);
            expect(refused.say).toEqual(words.NOTHING_SENT.access);
        }
    });

    it('looks again after the upload: access lost while a file uploads keeps it back', async () => {
        const admin = orbit();
        uploadAttachmentWithLink.mockImplementation(async () => {
            admin.getBotFile.mockRejectedValue(new Error('revoked'));
            return { location: 'https://files.example.test/late.xlsx' };
        });
        const client = botClient();
        const result = await bubble(service({}), splitCall(), client, admin);
        expect(client.sendFile).not.toHaveBeenCalled();
        expect(result.stopped).toBe('access');
    });

    it('after a send that failed, says which went and which wait, and sends only the rest when asked', async () => {
        const memory = {};
        const ai = service(memory);
        const failing = botClient({ sendFile: vi.fn(async (_s: string, _u: string, name: string) => { if (name.endsWith('P2.xlsx')) throw new Error('down'); }) });
        const first = await bubble(ai, splitCall(), failing);
        expect(first.say).toEqual({
            en: `${words.partsWaiting(3, NAMES.slice(0, 1), NAMES.slice(1)).en} ${words.NOTHING_SENT.failed.en}`,
            ar: expect.any(String),
        });
        (memory as { filesMade?: Map<string, unknown> }).filesMade?.clear();
        const client = botClient();
        const rest = await bubble(ai, splitCall(), client);
        expect(sentNames(client)).toEqual(NAMES.slice(1));
        expect(rest.files.map((file: Result) => file.state)).toEqual(['sent before', 'sent', 'sent']);
    });

    it('will not finish a set from a source that changed in between', async () => {
        const memory: { filesMade?: Map<string, unknown> } = {};
        const ai = service(memory);
        await bubble(ai, splitCall(), botClient({ sendFile: vi.fn(async (_s: string, _u: string, name: string) => { if (!name.endsWith('P1.xlsx')) throw new Error('down'); }) }));
        memory.filesMade?.clear();
        source = workbook([{ name: 'Orders', rows: [['Project ID', 'Item'], ['P1', 'Desk'], ['P2', 'Stool'], ['P3', 'Lamp']] }]);
        const client = botClient();
        const result = await bubble(ai, splitCall(), client);
        expect(client.sendFile).not.toHaveBeenCalled();
        expect(result.say).toEqual(words.NOTHING_SENT.stale);
    });

    it('says nothing was sent when the upload fails', async () => {
        uploadAttachmentWithLink.mockResolvedValue(null);
        const client = botClient();
        const result = await bubble(service({}), splitCall(), client);
        expect(client.sendFile).not.toHaveBeenCalled();
        expect(result.say).toEqual(words.NOTHING_SENT.failed);
    });

    it('makes and sends once however often the same request comes in a turn', async () => {
        const client = botClient();
        const admin = orbit();
        const ai = service({});
        await FileParser.withLoadedFiles(loaded(), () => ai['executeToolCalls']([splitCall(), splitCall()], client as never, admin as never, undefined, 'uuid-1', 'bubble-1', 'bot1', 7));
        await bubble(ai, splitCall(), client, admin);
        expect(sentNames(client)).toEqual(NAMES);
    });
});

describe('in a direct message', () => {
    it('waits apart from the other media, goes with the reply, and counts as sent only when it went', async () => {
        const memory = person();
        const ai = service(memory);
        const result = await direct(ai, splitCall());
        expect(memory.pendingMedia).toEqual([]);
        expect(waitingSheetParts(memory)).toBe(3);
        expect(result.files.map((file: Result) => file.state)).toEqual(['with this reply', 'with this reply', 'with this reply']);
        expect(ai['formatToolResult']({ id: 't', name: 'copy_spreadsheet', result } as never, 'bot1')).toContain("don't say they were delivered");
        const parts = takeSheetParts(memory);
        expect(parts.map((part) => [part.name, part.audience, part.sheetPart.forOne])).toEqual(NAMES.map((name) => [name, -3, true]));
        // The first went, the others did not: asked again, only the others are made to go
        parts[0].sheetPart.sent();
        (memory as { filesMade?: Map<string, unknown> }).filesMade?.clear();
        await direct(ai, splitCall());
        expect(takeSheetParts(memory).map((part) => part.name)).toEqual(NAMES.slice(1));
    });

    it('sends what fits in one reply and says which wait', async () => {
        const memory = person({ maxPendingMedia: 2 });
        const result = await direct(service(memory), splitCall());
        expect(takeSheetParts(memory).map((part) => part.name)).toEqual(NAMES.slice(0, 2));
        expect(result.say).toEqual(words.partsWaiting(3, NAMES.slice(0, 2), NAMES.slice(2)));
    });

    it('asks again at the moment a file goes: no once the file is no longer theirs', async () => {
        const memory = person();
        const admin = orbit();
        await direct(service(memory), call('copy_spreadsheet', {}), admin);
        const [part] = takeSheetParts(memory);
        expect(await part.sheetPart.stillAllowed()).toBe(true);
        admin.getBotFile.mockRejectedValue(new Error('forgotten'));
        expect(await part.sheetPart.stillAllowed()).toBe(false);
    });
});

describe('what is asked before anything is made', () => {
    it('refuses a request cut off at the length cap', async () => {
        const admin = orbit();
        const result = await direct(service(), editCall(), admin, true);
        expect(result).toEqual({ error: SPREADSHEET_CUT_OFF_MESSAGE });
        expect(admin.getBotFile).not.toHaveBeenCalled();
    });

    it('refuses a file that is not a spreadsheet, a bad id and a change with no value', async () => {
        expect((await direct(service(), splitCall(), orbit('notes.pdf'))).say).toEqual(words.NOT_A_SPREADSHEET);
        expect((await direct(service(), call('copy_spreadsheet', { id: 'the orders file' }))).error).toContain('file id');
        expect((await direct(service(), call('edit_spreadsheet_copy', { changes: [{ cell: 'B2', type: 'text' }] }))).error).toContain('new value for B2');
        expect(uploadAttachmentWithLink).not.toHaveBeenCalled();
    });

    it('asks the column when it was not given', async () => {
        const result = await direct(service(), call('copy_spreadsheet', { split: {} }));
        // One column looks like an ID, the other does not: it still asks, and never picks
        expect(result.outcome).toBe('ask');
        expect(result.say.en).toContain('Project ID');
    });

    it('makes a values-only copy only after it was offered and the person has spoken since', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(1_000);
        source = workbook([{ name: 'Orders', rows: [['Project ID', 'Item'], ['P1', 'Desk']], with: (s) => (s['!merges'] = []) }]);
        const styled = workbook([{ name: 'Orders', rows: [['a', 'b'], [1, 2]], with: (s) => ((s.A1 = { t: 'n', v: 1, f: '0+1' }), (s['!ref'] = 'A1:B2')) }]);
        source = styled;
        const memory = person({ conversationHistory: [{ sender: 'person', timestamp: 900 }] });
        const ai = service(memory);
        const again = () => (memory as { filesMade?: Map<string, unknown> }).filesMade?.clear();
        // Before any offer
        expect((await direct(ai, editCall(true))).error).toContain('only after they say yes');
        const offer = await direct(ai, editCall());
        expect(offer.outcome).toBe('ask');
        expect(offer.say).toEqual(words.editRefused(['formulas'], true));
        // In the same turn: the person has not answered
        again();
        expect((await direct(ai, editCall(true))).error).toContain('only after they say yes');
        expect(uploadAttachmentWithLink).not.toHaveBeenCalled();
        vi.setSystemTime(2_000);
        memory.conversationHistory.push({ sender: 'person', timestamp: 2_000 });
        again();
        const made = await direct(ai, editCall(true));
        expect(made.outcome).toBe('made');
        expect(made.say.en).toContain(words.valuesCopyDone({ links: 0, savedFormulas: 1, notCarried: ['formulas'], hiddenTabsLeftOut: 0, changed: [{ tab: 'Orders', cell: 'B2' }] }).en.split('.')[0]);
    });

    it('words a parser that is busy, too slow or stopped, and lets the same request be tried again', async () => {
        const run = vi.spyOn(FileParser, 'runSheetOp');
        const memory = person();
        const ai = service(memory);
        for (const [outcome, line] of [['busy', words.READER_STOPPED.busy], ['timeout', words.READER_STOPPED.timeout], ['safety_limit', words.READER_STOPPED.safety_limit], ['crashed', words.READER_STOPPED.other]] as const) {
            run.mockRejectedValueOnce(new PoolRefusal(outcome, 'x'));
            expect((await direct(ai, splitCall())).say, outcome).toEqual(line);
        }
        run.mockRestore();
        expect((await direct(ai, splitCall())).outcome).toBe('made');
    });

    it('logs what was done, how it ended and how long, never a name, a value or a link', async () => {
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        uploadAttachmentWithLink.mockImplementation(async (_bytes: Buffer, _type: string, name: string) => {
            if (name.endsWith('P2.xlsx')) throw new Error(`could not upload ${name} to https://files.example.test`);
            return { location: 'https://files.example.test/one.xlsx' };
        });
        await bubble(service({}), splitCall());
        const lines = [...log.mock.calls, ...warn.mock.calls].map((args) => args.join(' ')).filter((line) => line.includes('[SpreadsheetTools]'));
        expect(lines).toEqual([expect.stringMatching(/op=split outcome=made files=3 stopped=failed ms=\d+$/), expect.stringContaining('Could not send a file')]);
        expect(lines.join()).not.toMatch(/Orders|P1|P2|Desk|https?:/);
    });
});
