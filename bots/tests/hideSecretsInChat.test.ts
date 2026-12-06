import { describe, expect, it } from 'vitest';
import { HIDDEN, StreamHider, hideSecrets, hideSecretsInContent, holdsSecret } from '../server/hideSecretsInChat';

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
        ['a bare "code is"', 'your code is 482913', `your code is ${HIDDEN}`],
        ['a code to sign in', 'Use the code to sign in: 482913', `Use the code to sign in: ${HIDDEN}`],
        ['the code we sent', 'The code we sent is 482913.', `The code we sent is ${HIDDEN}.`],
        ['the code to log in', 'The code to log in is 482913.', `The code to log in is ${HIDDEN}.`],
        ['a code with a letter in front', 'Google verification code is G-482913', `Google verification code is ${HIDDEN}`],
        ['an Arabic code with words between', 'رمز التحقق الخاص بك هو 482913', `رمز التحقق الخاص بك هو ${HIDDEN}`],
        ['a code in Arabic-Indic digits after "your code is"', 'your code is ٤٨٢٩١٣', `your code is ${HIDDEN}`],
        ['an OTP of six digits', 'Your OTP 482913 expires', `Your OTP ${HIDDEN} expires`],
        ['the first four characters of a key', 'The key re_XWcA… was revoked', `The key ${HIDDEN} was revoked`],
        ['the first two characters of a strict key', 'The key ghp_aB… was revoked', `The key ${HIDDEN} was revoked`],
        ['a GitHub token cut after four', 'ghp_aB3… leaked', `${HIDDEN} leaked`],
        ['a bare strict prefix with an ellipsis', 'It began pk_live_… and ended', `It began ${HIDDEN} and ended`],
        ['a cut key with no digit after "API key:"', 'API key: AbCdEfGh… was shown', `API key: ${HIDDEN} was shown`],
        ['an Arabic "your key is"', 'مفتاحك هو re_XWcA8Yvo1234', `مفتاحك هو ${HIDDEN}`],
        ['a key in backticks', 'the key `re_XWcA8Yvo…` was off', `the key \`${HIDDEN}\` was off`],
        ['a key in bold', 'the key **re_XWcA8Yvo…** was off', `the key **${HIDDEN}** was off`],
        ['a key split by zero-width characters', 'the key re_XW\u200BcA8Yvo\u200D1234 was off', `the key ${HIDDEN} was off`],
        ['a long promo-like code value in a link', 'https://x.example/cb?code=4%2F0AbCdEfGhIjKlMnOpQrSt', 'https://x.example/cb?code=[hidden]'],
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
        'Use the promo link https://shop.example/sale?code=SUMMER2026 today',
        'Error code 404504 and status code: 500200 were logged; the zip code is 94105; area code 965.',
        'Use `my_var3Able` and `ab_Test123` and key_Points2Remember in the sketch.',
        'Our otp 2026 roadmap is out',
        'Source code is 482913 lines long',
        'The code is 1200 lines long. The code: 3000 rows processed. Use code 2024 to get started.',
        'The code is 90210 for Beverly Hills. Order code is 482913. SKU code: 12345678. Your booking code is 482913.',
        'رمز البريد في الرياض 12345 ورمز المنتج رقم 2024 وكود الخصم هو 2025',
        'The password is required... Your token expired... Your key is missing... The secret ingredient...',
        'Call re_10… or fc-12… Barcelona or fc-AB… today',
        'Group 👨‍👩‍👧 and family 👩‍💻 kept whole',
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

    it.each([
        ['look-alike links', 'a.'.repeat(100_000)],
        ['"key=" over and over', 'key='.repeat(50_000)],
        ['"password=" over and over', 'password='.repeat(22_000)],
        ['"key: " then a long run', 'word '.repeat(40_000) + 'key: ' + 'a1'.repeat(50_000)],
        ['"code is " over and over', 'code is '.repeat(40_000)],
        ['"https://" over and over', 'https://a'.repeat(40_000)],
        ['one long run with no blank', 'ab1_'.repeat(100_000)],
        ['a private key begin with no end', '-----BEGIN PRIVATE KEY-----'.repeat(5_000)],
        ['an Arabic code word over and over', 'رمز التحقق '.repeat(30_000)],
    ])('reads a 200,000-character text of %s in well under two seconds', (_what, long) => {
        const started = Date.now();
        hideSecrets(long);
        expect(Date.now() - started).toBeLessThan(2000);
    });

    it('a key in the middle of a very long text is still hidden, also at the edge between two pieces', () => {
        const filler = 'word '.repeat(6399);
        const said = `${filler}the key re_XWcA8Yvo1234 is off ${filler}`;
        expect(hideSecrets(said)).toBe(`${filler}the key ${HIDDEN} is off ${filler}`);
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

describe('StreamHider', () => {
    it('holds back what could still turn out to be a secret, shows plain words at once, and never shows a key that arrived in two pieces', () => {
        const hider = new StreamHider();
        // Plain words go out at once
        expect(hider.push('Hello there ')).toBe('Hello there ');
        expect(hider.push('my friend')).toBe('my friend');
        // After a credential word, what follows waits while a secret could still be coming
        const shown = ['. The key re_XW', 'cA8Yvo1234 is ', 'off now, and that is all of it, so we carry on with plain words for a good while longer than the reach of a key, ok.'].map((piece) => hider.push(piece));
        expect(shown.join('')).not.toMatch(/re_XW|cA8Yvo/);
        expect(`Hello there my friend${shown.join('')}${hider.finish()}`).toBe(`Hello there my friend. The key ${HIDDEN} is off now, and that is all of it, so we carry on with plain words for a good while longer than the reach of a key, ok.`);
        expect(hider.all()).toContain(`The key ${HIDDEN} is off now`);
    });

    it.each([
        ['a code split in two', ['Your login code is 482', '913 now.'], `Your login code is ${HIDDEN} now.`],
        ['a prefix split from its key', ['the key re', '_XWcA8Yvo1234 is off'], `the key ${HIDDEN} is off`],
        ['a key split three ways', ['the key r', 'e_XWc', 'A8Yvo1234 is off'], `the key ${HIDDEN} is off`],
        ['plain words are never held up', ['Hello ', 'there', ' friend'], 'Hello there friend'],
        ['a bearer value in three pieces', ['Send Bearer ', 'abcdef', 'ghijk1234 now'], `Send Bearer ${HIDDEN} now`],
        ['a password in three pieces', ['password: hunter', '2', '!x ok'], `password: ${HIDDEN} ok`],
        ['a login in a link', ['open https://user', ':pa55word@host.example/x'], `open https://${HIDDEN}@host.example/x`],
        ['a code that is named after it', ['482913 ', 'is your verification code'], `${HIDDEN} is your verification code`],
    ])('%s: never shown in a piece, and whole at the end', (_what, pieces, whole) => {
        const hider = new StreamHider();
        const shown = pieces.map((piece) => hider.push(piece));
        expect(shown.join('') + hider.finish()).toBe(whole);
        expect(shown.join('')).not.toMatch(/482|913|XWc|re_|e_XW|abcdef|hunter|pa55|user:/);
    });

    it('a very long reply is still cleaned, and read in time', () => {
        const hider = new StreamHider();
        const started = Date.now();
        let shown = '';
        for (let i = 0; i < 6000; i++) shown += hider.push(`word${i % 7} key re_XWcA8Yvo${i}x `);
        shown += hider.finish();
        expect(Date.now() - started).toBeLessThan(3000);
        expect(shown).not.toContain('XWcA8Yvo');
        expect(shown.startsWith(`word0 key ${HIDDEN} `)).toBe(true);
    });

    it('past 16,000 characters the words before a secret are still in sight (a token, a code and a bearer value split across pieces)', () => {
        const hider = new StreamHider();
        let shown = hider.push('plain words go out. '.repeat(850));
        for (const piece of ['the token is ', 'abcd1234efgh ', 'and the verification code is ', '482913 ', 'then Bearer ', 'abcdef123456 done ', 'plain end '.repeat(40)]) shown += hider.push(piece);
        shown += hider.finish();
        expect(shown).not.toMatch(/abcd1234|482913|abcdef123456/);
        expect(shown).toContain(`the token is ${HIDDEN}`);
        expect(shown).toContain(`verification code is ${HIDDEN}`);
        expect(shown).toContain(`Bearer ${HIDDEN}`);
    });

    it('a reset starts a new text', () => {
        const hider = new StreamHider();
        hider.push('one two ');
        hider.reset();
        expect(hider.push('three four ')).toBe('three four ');
    });
});
