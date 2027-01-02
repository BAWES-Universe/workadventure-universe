import { describe, expect, it } from 'vitest';
import { tapKind, unwatchedTap } from '../TapOnly';

describe('money in pounds, PHP or CAD under a plain name', () => {
    it.each([
        ['add_item', 'Gmail', { topup: '50 pounds' }],
        ['create_list', 'Notion', { to_send: '50 CAD' }],
        ['add_item', 'Gmail', { value: 'PHP 500' }],
        ['send_message', 'Slack', { to: 'Ali', text: 'hi', extra: '50 pounds' }],
    ])('%s on %s asks for a tap', (name, app, args) => {
        expect(tapKind({ name, app, args })).toBe('pay');
    });

    it.each([
        ['add_entry', { weight: '150 pounds' }],
        ['create_item', { language: 'PHP 8' }],
        ['create_event', { location: '5 Pounds Gym' }],
    ])('%s with %o is no payment', (name, args) => {
        expect(tapKind({ name, app: 'Notion', args })).not.toBe('pay');
    });
});

describe('what costs by being switched on', () => {
    it.each([
        ['send_message', 'Telegram', { chat: 'x', text: 'hi', allow_paid_broadcast: true }],
        ['create_invitation', 'GitHub', { invitee: 'sara', seats: 5 }],
        ['create_post', 'Facebook', { message: 'hi', boost: true }],
    ])('%s on %s asks for a tap', (name, app, args) => {
        expect(tapKind({ name, app, args })).toBe('pay');
    });
});

describe('Notion named only by the App', () => {
    it('takes a tap to archive a page', () => {
        expect(tapKind({ name: 'update_page', app: 'Notion', args: { page: 'Notes', archived: true } })).toBe('delete');
    });
});

describe('a cart sent in a run nobody watches', () => {
    it.each(['submit_cart', 'confirm_cart', 'place_basket_order'])('%s asks, whatever the App is called', (name) => {
        expect(unwatchedTap({ name, app: 'Best Store', args: {} })).toBe(true);
    });
});

describe('a name that only looks like money', () => {
    it.each([
        ['send_message', 'Slack', { channel: 'php-8', text: 'hi' }],
        ['send_message', 'Slack', { to: 'PHP 8', text: 'hi' }],
        ['create_issue', 'GitHub', { title: 'x', labels: ['PHP 8'] }],
        ['create_task', 'Todoist', { content: 'x', project: 'PHP 8', unpaid: true }],
        ['create_post', 'Instagram', { caption: 'x', is_paid_partnership: true }],
    ])('%s on %s with %o is no payment', (name, app, args) => {
        expect(tapKind({ name, app, args })).not.toBe('pay');
    });

    it.each([
        { allow_paid_broadcast: 'true' },
        { boost: 'yes' },
        { boost: { days: 3 } },
        { seat_count: 5 },
        { stars: 5 },
        { promoted: true },
    ])('%o costs, however it is written', (extra) => {
        expect(tapKind({ name: 'send_message', app: 'Telegram', args: { chat: 'x', text: 'hi', ...extra } })).toBe('pay');
    });

    it.each(['submit_carts', 'send_cart', 'submit_bag'])('%s asks in a run nobody watches', (name) => {
        expect(unwatchedTap({ name, app: 'Tools', args: {} })).toBe(true);
    });
});
