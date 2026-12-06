import { describe, expect, it } from 'vitest';
import { HIDDEN, hideSecrets, hideSecretsInContent, holdsSecret } from '../server/hideSecretsInChat';

// Every key, token and code below is MADE UP (frames of the 6 Dec "tell once" mock use made-up names too): no real credential is in this file.

describe('hideSecrets: what is hidden', () => {
    it.each([
        ['a cut-short key with an ellipsis, as the Brick quoted it', 'Postline: your key pl_7Hq2Xk9… was found public.', `Postline: your key ${HIDDEN} was found public.`],
        ['a cut-short key with three dots', 'a key starting re_XWcA8Yvo... was revoked', `a key starting ${HIDDEN} was revoked`],
        ['a key after "starting"', 'a key starting pl_7Hq2Xk9 was found', `a key starting ${HIDDEN} was found`],
        ['the first characters of a key said bare', 'The revoked key re_XWcA8Yvo is gone', `The revoked key ${HIDDEN} is gone`],
        ['a whole provider key', 'Use sk-ant-api03-Ab12Cd34Ef56Gh78 for it', `Use ${HIDDEN} for it`],
        ['a GitHub token', 'token ghp_1234567890abcdefghijABCDEFGHIJ1234 leaked', `token ${HIDDEN} leaked`],
        ['an AWS key id', 'AKIAABCDEFGHIJKLMNOP is the id', `${HIDDEN} is the id`],
        ['a key in quotes after "key:"', 'API key: "Zx81aQ92mLp0Rt5v"', `API key: "${HIDDEN}"`],
        ['a password with a digit', 'password: hunter2x', `password: ${HIDDEN}`],
        ['a bearer token', 'curl -H "Authorization: Bearer abc123def456ghi789"', `curl -H "Authorization: ${HIDDEN}"`],
        ['a bare bearer value', 'it sent Bearer a1b2c3d4e5f6 along', `it sent Bearer ${HIDDEN} along`],
        ['a login in a link', 'open https://sara:pw1234@host.example/x now', `open https://${HIDDEN}@host.example/x now`],
        ['a secret in a link', 'see https://x.example/cb?state=ok&token=AbC123xyz789&lang=en', `see https://x.example/cb?state=ok&token=${HIDDEN}&lang=en`],
        ['a signature in a link', 'https://s3.example/f?X-Amz-Signature=0123456789abcdef', `https://s3.example/f?X-Amz-Signature=${HIDDEN}`],
        ['a login code with words', 'Your verification code is 482913. Do not share it.', `Your verification code is ${HIDDEN}. Do not share it.`],
        ['a login code split in two', 'login code: 482-913', `login code: ${HIDDEN}`],
        ['a code before its words', '482913 is your verification code', `${HIDDEN} is your verification code`],
        ['an OTP', 'OTP 482913 expires soon', `OTP ${HIDDEN} expires soon`],
        ['an Arabic login code', 'رمز التحقق 482913 صالح', `رمز التحقق ${HIDDEN} صالح`],
        ['an Arabic login code in Arabic digits', 'رمز التحقق ٤٨٢٩١٣', `رمز التحقق ${HIDDEN}`],
        ['a JWT', 'the token eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4 failed', `the token ${HIDDEN} failed`],
    ])('%s', (_what, said, expected) => {
        expect(hideSecrets(said)).toBe(expected);
        expect(holdsSecret(said)).toBe(true);
    });

    it('a private key block, to its end; and to the end of the text when it was cut', () => {
        expect(hideSecrets('here\n-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\nabc\n-----END PRIVATE KEY-----\nbye')).toBe(`here\n${HIDDEN}\nbye`);
        expect(hideSecrets('here\n-----BEGIN RSA PRIVATE KEY-----\nMIIEvQIBADANBg\nabc')).toBe(`here\n${HIDDEN}`);
    });

    it('hiding twice changes nothing more', () => {
        const once = hideSecrets('Your key pl_7Hq2Xk9… and code is 482913');
        expect(hideSecrets(once)).toBe(once);
    });
});

describe('hideSecrets: what stays', () => {
    it.each([
        'Design review in 2 hours, 1:00 PM.',
        'Your bank: a login code was asked for at 1:03 PM. If that wasn’t you, call your bank.',
        'It’s your key named Main, made 16 May. Make a new one in Postline’s settings.',
        'The verification code was requested in 2026 and nothing else happened.',
        'Invoice INV-2024-0012 for $19.00 is due 2026-12-06.',
        'Order 99881234 shipped; tracking 1Z999AA10123456784.',
        'See https://example.com/pricing?plan=pro&utm_source=mail for the details.',
        'Basic plan costs less; the bearer of the news left.',
        'Password is required to sign in. The token is valid for a day.',
        'Run re_run_job to start again, or the snake_case_name_2 helper.',
        'no_reply_X1Y2Z3@mail.example sent it',
        'Wi-Fi6 router and covid-19 update',
        'Meeting at 10:58 on 12/06, room 4021, call 800-555-0100.',
        'مرحباً، اجتماعك في الساعة 3:00 مساءً',
        'سرعة الإنترنت 1000 ميغابت',
        'The key milestones for Q4 are listed below.',
    ])('leaves %j as it is', (said) => {
        expect(hideSecrets(said)).toBe(said);
        expect(holdsSecret(said)).toBe(false);
    });

    it('text with nothing in it comes back as the same string', () => {
        const said = 'Hello, how can I help?';
        expect(hideSecrets(said)).toBe(said);
        expect(hideSecrets('')).toBe('');
        expect(hideSecrets('ab')).toBe('ab');
    });

    it('keeps a long text fast (no pattern backtracks on a large message)', () => {
        const long = 'word '.repeat(40000) + 'key: ' + 'a1'.repeat(50000);
        const started = Date.now();
        hideSecrets(long);
        expect(Date.now() - started).toBeLessThan(2000);
    });
});

describe('hideSecretsInContent', () => {
    it('cleans the words of a message and its edit, and nothing else of it', () => {
        const content = {
            msgtype: 'm.text',
            body: 'key pl_7Hq2Xk9… is off',
            formatted_body: '<p>key pl_7Hq2Xk9… is off</p>',
            'm.new_content': { msgtype: 'm.text', body: 'key pl_7Hq2Xk9… is off' },
            'm.relates_to': { event_id: '$Xy_Ab12Cd34Ef56Gh78Ij90Kl12Mn34Op56Qr78St90U' },
            'universe.card': { id: 'pl_7Hq2Xk9abcdef' },
        };
        const cleaned = hideSecretsInContent(content);
        expect(cleaned.body).toBe(`key ${HIDDEN} is off`);
        expect(cleaned.formatted_body).toBe(`<p>key ${HIDDEN} is off</p>`);
        expect((cleaned['m.new_content'] as { body: string }).body).toBe(`key ${HIDDEN} is off`);
        expect(cleaned['m.relates_to']).toEqual(content['m.relates_to']);
        expect(cleaned['universe.card']).toEqual(content['universe.card']);
        // The original is not changed
        expect(content.body).toBe('key pl_7Hq2Xk9… is off');
    });

    it('a message with nothing to hide is the same object; a file or picture is never read as prose', () => {
        const said = { msgtype: 'm.text', body: 'All good.' };
        expect(hideSecretsInContent(said)).toBe(said);
        const file = { msgtype: 'm.file', body: 'key-re_XWcA8Yvo1234.txt', url: 'mxc://x/y' };
        expect(hideSecretsInContent(file)).toBe(file);
    });
});

describe('what a Brick is told', () => {
    it('never to show part of a key or code, to say "sent" or "changed" only after a tool said so, and not to promise "from now on" (S4, honest receipts)', async () => {
        const { BRICK_WORK_RULES } = await import('../ai/brickRules');
        expect(BRICK_WORK_RULES).toContain('Never show any part of a key, token, password or login code, not even its first characters');
        expect(BRICK_WORK_RULES).toContain('only when a tool in this reply answered that it was done');
        expect(BRICK_WORK_RULES).toContain('Never promise how you will behave "from now on"');
        expect(BRICK_WORK_RULES).toContain('is a question: answer it');
    });
});
