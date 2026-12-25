/**
 * The cases of the sixth review of the spoken yes (25 Dec 2026): which way money goes is said only where it is sure, either
 * way; a payment's card says its amount once; and the Arabic question says a currency by its name.
 */
import { describe, expect, it } from 'vitest';
import { argumentLines, buildAsk, type CardFacts } from '../ApprovalCard';
import { composeQuestion, payKey } from '../SpokenAsk';
import { saidMoney } from '../SpokenLines';

const facts = (toolName: string, title: string, args: Record<string, unknown>, actsAs = 'Bank') => ({ toolName, title, actsAs, lines: argumentLines(args), args, notReviewed: false });
const TO = { to: 'Ali', total: 5, currency: 'KWD' };

/** A direction said either way, or the short line of money going out. */
const A_DIRECTION = /I'll ask|asked from|goes to|paid to|^5 KWD|سأطلب|مطلوب من|يوصل إلى|الدفع إلى|^5 دينار/;

describe('asking them for money is said only where no input says otherwise', () => {
    it.each([
        ['CREATE_INVOICE', 'Create invoice', { type: 'bill' }],
        ['CREATE_INVOICE', 'Create invoice', { invoice_type: 'purchase' }],
        ['CREATE_INVOICE', 'Create invoice', { documentType: 'supplier' }],
        ['SEND_INVOICE', 'Send invoice', { direction: 'payable' }],
        ['SEND_INVOICE', 'Send invoice', { send_email: true }],
        ['REQUEST_MONEY', 'Request money', { is_request: false }],
        ['REQUEST_MONEY', 'Request money', { is_request: 'false' }],
        ['REQUEST_MONEY', 'Request money', { direction: 'outgoing' }],
        ['REQUEST_MONEY', 'Request money', { kind: 'gift' }],
        ['REQUEST_MONEY', 'Request money', { mode: 'split' }],
    ])('%s %s %o only names them', (name, title, extra) => {
        const call = facts(name, title, { ...TO, ...extra });
        for (const arabic of [false, true]) {
            const said = composeQuestion(call, arabic)!;
            expect(said).not.toMatch(A_DIRECTION);
            expect(said).toContain(arabic ? 'الاسم المذكور Ali' : 'It names Ali');
        }
        expect(payKey(call)).not.toHaveProperty('request');
    });

    it.each([{ is_request: true }, { type: 'request' }, { payment_type: 'money_request' }, { direction: '' }, { type: null }])('still asks them with %o', (extra) => {
        expect(composeQuestion(facts('REQUEST_MONEY', 'Request money', { ...TO, ...extra }), false)).toBe("I'll ask Ali for 5 KWD with Bank. OK?");
    });
});

describe('money is said to go to them only where it surely goes out', () => {
    it.each([
        ['COLLECT_MONEY', 'Collect money', {}],
        ['RECEIVE_PAYMENT', 'Receive payment', {}],
        ['CREATE_CHARGE', 'Create charge', {}],
        ['BANK_COLLECT', 'Collect', {}],
        ['SEND_MONEY', 'Send money', { is_request: true, note: 'x', flavour: 'y' }],
        ['SEND_MONEY', 'Send money', { is_request: false }],
        ['SEND_MONEY', 'Send money', { type: 'collect' }],
        ['SEND_PAYMENT', 'Send payment', { direction: 'incoming' }],
        ['SEND_PAYMENT', 'Send payment', { method: 'direct_debit' }],
        ['SEND_PAYMENT', 'Send payment', { funding: { pull: true } }],
        ['SEND_PAYMENT', 'Send payment', { options: '{"receive":true}' }],
        ['CREATE_PAYMENT', 'Create payment', { payer: 'Ali' }],
        ['BANK_PAY_BILL', 'Pay bill', {}],
        ['SEND_PAYMENT', 'Send payment link', {}],
    ])('%s %s %o only names them', (name, title, extra) => {
        for (const who of [{ to: 'Ali' }, { merchant: 'Ali' }]) {
            const call = facts(name, title, { total: 5, currency: 'KWD', ...who, ...extra });
            for (const arabic of [false, true]) {
                const said = composeQuestion(call, arabic);
                // With nobody named by a "send", it is tapped
                if (said) expect(said).not.toMatch(A_DIRECTION);
            }
        }
    });

    it.each([
        ['BANK_SEND_PAYMENT', 'Send payment', TO, '5 KWD to Ali, with Bank. OK?'],
        ['BANK_CREATE_TRANSFER', 'Create transfer', TO, '5 KWD to Ali, with Bank. OK?'],
        ['BANK_CREATE_PAYOUT', 'Create payout', TO, '5 KWD to Ali, with Bank. OK?'],
        ['BANK_PLACE_ORDER', 'Place order', { merchant: 'Ali', total: 5, currency: 'KWD' }, "I'll buy from Ali for 5 KWD with Bank. OK?"],
    ])('%s keeps the short line', (name, title, args, said) => {
        expect(composeQuestion(facts(name, title, args), false)).toBe(said);
    });
});

describe("the Arabic question says a currency's name", () => {
    it.each([
        ['KWD', 'دينار كويتي'],
        ['SAR', 'ريال سعودي'],
        ['AED', 'درهم'],
        ['BHD', 'دينار بحريني'],
        ['QAR', 'ريال قطري'],
        ['OMR', 'ريال عماني'],
        ['USD', 'دولار'],
        ['EUR', 'يورو'],
        ['JPY', 'JPY'],
    ])('%s is said %s', (code, name) => {
        const call = facts('SEND_PAYMENT', 'Send payment', { to: 'Ali', amount: 45, currency: code });
        expect(composeQuestion(call, true)).toBe(`45 ${name} إلى Ali، عبر Bank. تمام؟`);
        expect(composeQuestion(call, false)).toBe(`45 ${code} to Ali, with Bank. OK?`);
        // The card and the slim bar keep the code
        expect(payKey(call)).toEqual({ who: 'Ali', amount: `45 ${code}` });
    });

    it('says it too where the amount and the currency stand as lines of their own', () => {
        const call = facts('SHOP_CREATE_REFUND', 'Create refund', { recipient: 'Ali', total: '45 KWD' }, 'Shop');
        expect(composeQuestion(call, true)).toContain('المبلغ 45 دينار كويتي.');
        expect(saidMoney('KWD', true)).toBe('دينار كويتي');
        expect(saidMoney('The KWD account', true)).toBe('The KWD account');
    });
});

describe("a payment card's amount", () => {
    const card = (args: Record<string, unknown>, toolName = 'BANK_SEND_PAYMENT', actsAs = 'Bank') =>
        buildAsk(
            {
                action: { id: 'a1', revision: 1, toolName, arguments: args, heading: 'deletesOrSends', status: 'waiting', reviewExpiresAt: '2026-12-25T10:00:00.000Z' },
                title: 'Send payment',
                actsAs,
                lines: argumentLines(args),
                offer: null,
                notReviewed: false,
                waitMinutes: 10,
            } as unknown as CardFacts,
            0
        ).lines;

    it('is one line with its currency', () => {
        expect(card({ to: 'Ali', amount: 45, currency: 'KWD' })).toEqual([
            { label: 'To', text: 'Ali' },
            { label: 'Amount', text: '45 KWD' },
        ]);
        expect(card({ currency: 'KWD', total: '45' })).toEqual([{ label: 'Total', text: '45 KWD' }]);
        const batch = { tools: [{ tool_slug: 'BANK_SEND_PAYMENT', arguments: { amount: 45, currency: 'KWD' } }] };
        const facts2 = card(batch, 'COMPOSIO_MULTI_EXECUTE_TOOL');
        expect(facts2.map((line) => line.text)).not.toContain('KWD');
    });

    it.each([
        ['small units', { amount: 4500, currency: 'USD' }, 'STRIPE_CREATE_TRANSFER', 'Stripe'],
        ['two amounts', { amount: 45, fee: 1, currency: 'KWD' }, 'BANK_SEND_PAYMENT', 'Bank'],
    ])('stays as it is with %s', (_what, args, toolName, actsAs) => {
        expect(card(args, toolName, actsAs)).toEqual(argumentLines(args));
    });
});
