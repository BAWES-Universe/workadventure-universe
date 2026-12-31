import { describe, expect, it, vi } from 'vitest';
import { createComputerRunner, whyOf, type RunnableJob, type RunnerEvent, type RunnerOrbit, type TurnOpened } from '../server/ComputerRunner';
import { runnerEventOf } from '../server/ComputerTurnStream';
import { HIDDEN, KNOWN_TOKENS, PLAIN_STEP, jwtRanges, looksLikeCommand, redactSecrets, safeStepLabel } from '../server/redactSecrets';

// The shapes seen on a real machine on dev: the job's own key in an assignment in front of the command, "+ N commands" after it
const KEY = 'cjt_8f3kQ2mZp0Lx9RtYvB4nWc7HdSa1JeUg';
const RAW = `T=${KEY} curl -s -m 10 -H "Authorization: Bearer ${KEY}" https://bot-server.example.test/v1/models + 7 commands`;
const SECRETS = [KEY, 'hunter2', 'sk-live-abcdefghijklmnop1234', 'dXNlcjpzZWNyZXRwYXNzd29yZDEyMzQ1Njc4OTA='];

const noSecret = (text: string) => {
    for (const secret of SECRETS) expect(text, `"${secret}" in: ${text}`).not.toContain(secret);
};

describe('hiding what a raw command carries', () => {
    it('says a command that starts with the job’s own key in an assignment as a plain description, keeping the count', () => {
        const label = safeStepLabel(RAW);
        expect(label).toBe(`${PLAIN_STEP} + 7 commands`);
        noSecret(label);
        expect(safeStepLabel(`T=${KEY} + 1 command`)).toBe(`${PLAIN_STEP} + 1 command`);
        expect(safeStepLabel(`T=${KEY}`)).toBe(PLAIN_STEP);
    });

    it('says any raw command as a plain description, whatever it holds', () => {
        for (const command of [
            'curl -s https://example.test/health',
            'cd /tmp && ls -la',
            'export TOKEN=abc123 && node run.js',
            "python3 -c 'print(1)'",
            'cat notes.txt | grep visa',
            'echo done > out.txt',
            'sudo apt-get install xdotool',
            'wget https://example.test/file.zip',
        ]) {
            expect(looksLikeCommand(command), command).toBe(true);
            expect(safeStepLabel(command), command).toBe(PLAIN_STEP);
        }
    });

    it('keeps a description a person can read, as it was', () => {
        for (const label of ['Opening the form', 'Typing the dates', "Clicking 'Submit'", 'Click export to PDF', 'Reading the page about the visa', 'Opening the cat photo gallery', 'Scrolling down']) {
            expect(looksLikeCommand(label), label).toBe(false);
            expect(safeStepLabel(label), label).toBe(label);
        }
    });

    it('hides a secret inside a description too: a header, an assignment, a URL with a password, a key by its shape', () => {
        noSecret(safeStepLabel(`Opening https://user:hunter2@example.test/account`));
        expect(safeStepLabel('Opening https://user:hunter2@example.test/account')).toBe(`Opening https://${HIDDEN}@example.test/account`);
        noSecret(safeStepLabel(`Using ${KEY} to sign in`));
        noSecret(safeStepLabel('Pasting sk-live-abcdefghijklmnop1234 into the form'));
        expect(safeStepLabel(`Using ${KEY} to sign in`)).toBe(`Using ${HIDDEN} to sign in`);
    });
});

describe('a label of several lines, or with tabs, is judged and hidden as the machine wrote it', () => {
    it('says a label with a command on any line as a plain description, and never shows an assignment that starts a line', () => {
        for (const label of [
            'Checking service\nPASSWORD=hunter2 curl https://example.test',
            'Checking service\n\tPASSWORD=hunter2',
            'Checking\nTOKEN=hunter2',
            'Opening the form\ncurl -s https://x.test',
            'Reading page\r\nexport KEY=hunter2',
            'PASSWORD=hunter2\nOpening the form',
            'Working\n\n\nT=sk-live-abcdefghijklmnop1234 run.sh + 3 commands',
        ]) {
            const said = safeStepLabel(label);
            expect(looksLikeCommand(label), label).toBe(true);
            expect(said, label).toMatch(new RegExp(`^${PLAIN_STEP}( \\+ \\d+ commands)?$`));
            noSecret(said);
        }
        expect(safeStepLabel('Working\nT=cjt_8f3kQ2mZp0Lx9RtYvB4nWc7HdSa1JeUg curl x + 3 commands')).toBe(`${PLAIN_STEP} + 3 commands`);
    });

    it('hides an assignment after a line break or a tab in any text, keeping the line it was on, and the name', () => {
        expect(redactSecrets('Checking service\nPASSWORD=hunter2 curl https://example.test')).toBe(`Checking service\nPASSWORD=${HIDDEN} curl https://example.test`);
        expect(redactSecrets('Note:\tSECRET=hunter2\tdone')).toBe(`Note:\tSECRET=${HIDDEN}\tdone`);
        expect(redactSecrets('PASSWORD=hunter2\nnext line')).toBe(`PASSWORD=${HIDDEN}\nnext line`);
        expect(redactSecrets('line one\r\n\tKEY="a b c"\r\nline three')).toBe(`line one\r\n\tKEY=${HIDDEN}\r\nline three`);
    });

    it('hides an assignment that begins a line in the computer’s own sentence about why it could not go on', () => {
        for (const words of ['I could not sign in.\nPASSWORD=hunter2 curl https://x.test [[failed]]', 'It refused me after:\n\tTOKEN=hunter2 run [[failed]]', 'Checking service\r\nPASSWORD=hunter2 [[failed]]']) {
            expect(whyOf(words), words).not.toContain('hunter2');
            expect(whyOf(words), words).toContain(HIDDEN);
        }
    });

    it('keeps a description a person can read on one line, with tabs and runs of spaces made single spaces, and its secrets hidden', () => {
        expect(safeStepLabel('Reading   the page\tabout   the visa')).toBe('Reading the page about the visa');
        expect(safeStepLabel(`Note:\tSECRET=hunter2\tdone`)).toBe(`Note: SECRET=${HIDDEN} done`);
    });
});

describe('a value is read whole, as the shell reads a word', () => {
    it('hides a value with an escaped space, an escaped quote, or quotes joined to plain characters, all of it', () => {
        const cases: Array<[string, string]> = [
            ['PASSWORD=two\\ words next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=a\\ b\\ c;echo', `PASSWORD=${HIDDEN};echo`],
            ['PASSWORD="say \\"hi\\" now" next', `PASSWORD=${HIDDEN} next`],
            ["PASSWORD=it\\'s\\ here next", `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=pre"mid dle"post next', `PASSWORD=${HIDDEN} next`],
            ["PASSWORD='two words' next", `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=hunter2 next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD="two words" next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD="never closed words', `PASSWORD=${HIDDEN}`],
            ['x?token=abc&other=1', `x?token=${HIDDEN}&other=${HIDDEN}`],
        ];
        for (const [text, hidden] of cases) {
            expect(redactSecrets(text), text).toBe(hidden);
            for (const left of ['words', 'two', 'dle', 'closed', 'here', 'say', 'hi']) if (!hidden.includes(left)) expect(redactSecrets(text), text).not.toContain(left);
        }
    });

    it('hides an unclosed double quote that ends in a lone backslash, and the rest of an incomplete escape', () => {
        expect(redactSecrets('PASSWORD="hunter2\\')).toBe(`PASSWORD=${HIDDEN}`);
        expect(redactSecrets('warn: PASSWORD="hunter2 two\\')).toBe(`warn: PASSWORD=${HIDDEN}`);
        expect(redactSecrets('PASSWORD=hunter2\\')).toBe(`PASSWORD=${HIDDEN}`);
    });

    it('hides a command substitution, a backtick command or an expansion in a value, all of it', () => {
        const cases: Array<[string, string]> = [
            ["PASSWORD=$(printf '%s' 'hunter2') next", `PASSWORD=${HIDDEN} next`],
            ["PASSWORD=$(printf '%s' 'hunter2')", `PASSWORD=${HIDDEN}`],
            ['PASSWORD=$(echo "a ) b" | tr a-z A-Z) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=$(cat $(echo hunter2.txt)) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=$((1 + 2)) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=`printf hunter2 x` next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=${HUNTER:-hunter2 x} next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD="$(printf hunter2 x) y" next', `PASSWORD=${HIDDEN} next`],
            ["PASSWORD=pre$(printf '%s' 'hunter2')post next", `PASSWORD=${HIDDEN} next`],
            // where the end cannot be told, the rest of the text goes
            ["PASSWORD=$(printf '%s' 'hunter2'", `PASSWORD=${HIDDEN}`],
            ['PASSWORD=`printf hunter2 x', `PASSWORD=${HIDDEN}`],
            ['A=1 B=$(printf hunter2 x) C=3', `A=${HIDDEN} B=${HIDDEN} C=${HIDDEN}`],
        ];
        for (const [text, hidden] of cases) {
            expect(redactSecrets(text), text).toBe(hidden);
            expect(redactSecrets(text), text).not.toContain('hunter2');
        }
    });

    it('reads a comment inside a substitution as a comment: a `)` or a quote in it closes and opens nothing', () => {
        const cases: Array<[string, string]> = [
            ["PASSWORD=$(printf '%s' foo # )\nprintf '%s' 'hunter2')", `PASSWORD=${HIDDEN}`],
            ["PASSWORD=$(printf '%s' foo # )\nprintf '%s' 'hunter2') next", `PASSWORD=${HIDDEN} next`],
            ["PASSWORD=$(echo a # don't ) \necho hunter2) next", `PASSWORD=${HIDDEN} next`],
            ["PASSWORD=$(# ) first\nprintf hunter2) next", `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=$(echo a\n# ) one\n# ) two\necho hunter2) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=$(echo a; # ) c\necho hunter2) next', `PASSWORD=${HIDDEN} next`],
            // a comment with no line end after it runs to the end of the text, and so does the value
            ['PASSWORD=$(printf x # hunter2 ) next', `PASSWORD=${HIDDEN}`],
            // a nested substitution's comment too
            ['PASSWORD=$(echo $(echo a # ) \necho hunter2) b) next', `PASSWORD=${HIDDEN} next`],
        ];
        for (const [text, hidden] of cases) {
            expect(redactSecrets(text), text).toBe(hidden);
            expect(redactSecrets(text), text).not.toContain('hunter2');
        }
    });

    it('reads a `#` as a comment wherever Bash does: after a blank, a line break, or any of ; & | ( ) (and < >)', () => {
        // Each of these is a script Bash accepts, with the comment ending at its line
        for (const text of [
            'PASSWORD=$(echo a # )\nprintf hunter2) next',
            'PASSWORD=$(echo a\n# )\nprintf hunter2) next',
            'PASSWORD=$(echo a;# )\nprintf hunter2) next',
            'PASSWORD=$(echo a &# )\nprintf hunter2) next',
            'PASSWORD=$(echo a |# )\nprintf hunter2) next',
            'PASSWORD=$( (# )\nprintf hunter2) ) next',
            'PASSWORD=$( ( echo a )# )\nprintf hunter2) next',
            'PASSWORD=$( (printf ok)# )\nprintf hunter2) next',
        ]) expect(redactSecrets(text), JSON.stringify(text)).toBe(`PASSWORD=${HIDDEN} next`);
        expect(redactSecrets("PASSWORD=$( (printf ok)# )\nprintf '%s' 'hunter2')")).toBe(`PASSWORD=${HIDDEN}`);
        // after `<` or `>` a `#` is a comment too (Bash then wants a target and refuses the script): nothing of it closes anything
        for (const before of ['<', '>']) expect(redactSecrets(`PASSWORD=$(echo a ${before}# )\nprintf hunter2) next`), before).not.toContain('hunter2');
    });

    it('does not read an escaped blank or metacharacter as the end of a word: `\ #` is one word, and a `#` after it is no comment', () => {
        const cases: Array<[string, string]> = [
            ['PASSWORD=$(echo a # c )\n\n\n a \\ #echo $(echo a) echo $(# )\n hunter2) ; echo hunter2)', `PASSWORD=${HIDDEN}`],
            ['PASSWORD=$(echo \\ # ; hunter2) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=$(echo a\\;# ; hunter2) next', `PASSWORD=${HIDDEN} next`],
            // an even run of backslashes escapes nothing: the blank after it is a blank, and the comment is one
            ['PASSWORD=$(echo \\\\ # )\nprintf hunter2) next', `PASSWORD=${HIDDEN} next`],
            // a line continuation joins the lines: no word begins after it
            ['PASSWORD=$(echo a\\\n# ; hunter2) next', `PASSWORD=${HIDDEN} next`],
        ];
        for (const [text, hidden] of cases) {
            expect(redactSecrets(text), JSON.stringify(text)).toBe(hidden);
            expect(redactSecrets(text), JSON.stringify(text)).not.toContain('hunter2');
        }
    });

    it('reads what follows a name and `[` up to the matching `]` as one word (Bash does, for an array assignment): a `)` or a blank in it closes nothing', () => {
        const cases: Array<[string, string]> = [
            ['PASSWORD=$(echodo\\\n[[ || })) || \\\n && echo hunter2 ]])', `PASSWORD=${HIDDEN}`],
            ['PASSWORD=$(a[[)echo ${#x}; echo "hunter2 )" echo ]] < if)', `PASSWORD=${HIDDEN}`],
            ['PASSWORD=$(a[ ) ]=x; echo hunter2) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=$(ls a[0-9]* ; echo hunter2) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=$(echo ${a[1]} hunter2) next', `PASSWORD=${HIDDEN} next`],
            // no matching `]`: where the value ends cannot be told, so the rest goes
            ['PASSWORD=$(a[ ; echo hunter2) next', `PASSWORD=${HIDDEN}`],
        ];
        for (const [text, hidden] of cases) {
            expect(redactSecrets(text), JSON.stringify(text)).toBe(hidden);
            expect(redactSecrets(text), JSON.stringify(text)).not.toContain('hunter2');
        }
    });

    it('reads a comment as the end of its line even when it ends in a backslash, and joins a line continuation before it is judged', () => {
        // Each of these is a script Bash accepts whole (found by the differential test against Bash): the comment's backslash continues nothing, and a
        // line continuation joins what is before it to what is after it (so a `#` right after `$(` and a `case` after it keep their place)
        for (const text of [
            'PASSWORD=$(#xdo$; echo a\\\n# )\n hunter2 )',
            'PASSWORD=$(\\\n#);hunter2><  then$(( \' \\\n)',
            'PASSWORD=$(\\\ncase x in x) echo hunter2;; esac;echo ${#x})',
            'PASSWORD=$(echo a \\\n b\nx=1 # || # ${# && echo a\\\n# )\n hunter2  echo \')\')',
            'PASSWORD=$(# if ; { echo a; }; echo a\\\n# )\nhunter2)',
        ]) {
            expect(redactSecrets(text), JSON.stringify(text)).toBe(`PASSWORD=${HIDDEN}`);
        }
    });

    it('judges a word on the text with its line continuations taken out, as Bash does: a keyword split by one is still the keyword', () => {
        const nl = '\n';
        const bs = '\\';
        const cases: Array<[string, string]> = [
            [`PASSWORD=$(ca${bs}${nl}se x in x) printf hunter2;; esac) next`, `PASSWORD=${HIDDEN}`],
            [`PASSWORD=$(c${bs}${nl}ase x in x) printf hunter2;; esac) next`, `PASSWORD=${HIDDEN}`],
            [`PASSWORD=$(cas${bs}${nl}e x in x) printf hunter2;; esac) next`, `PASSWORD=${HIDDEN}`],
            // the here-document marker, the substitution, the comment and the subscript
            [`PASSWORD=$(cat <${bs}${nl}<EOF${nl}x )${nl}hunter2${nl}EOF${nl}) next`, `PASSWORD=${HIDDEN}`],
            [`PASSWORD=$${bs}${nl}(printf hunter2 ; echo a) next`, `PASSWORD=${HIDDEN} next`],
            [`PASSWORD=$(printf x ${bs}${nl}# ) ${nl}printf hunter2) next`, `PASSWORD=${HIDDEN} next`],
            [`PASSWORD=$(a${bs}${nl}[ ) ]=x; echo hunter2) next`, `PASSWORD=${HIDDEN} next`],
            // a name split by one is the name
            [`PASS${bs}${nl}WORD=hunter2 next`, `PASSWORD=${HIDDEN} next`],
        ];
        for (const [text, hidden] of cases) {
            expect(redactSecrets(text), JSON.stringify(text)).toBe(hidden);
            expect(redactSecrets(text), JSON.stringify(text)).not.toContain('hunter2');
        }
    });

    it('finds every part from the text as it was written: a pass that hid a part must not change where a quoted value ends', () => {
        const bs = '\\';
        const secrets = ['Authorization=abc', 'x Bearer abcdef', 'https://u:p@h/', 'sk-live-abcdefghijklmnop1234', 'Proxy-Authorization: Basic abc', '-H X=y'];
        for (const inside of secrets) {
            const text = `PASSWORD="${inside}${bs}"hunter2" next`;
            expect(redactSecrets(text), JSON.stringify(text)).not.toContain('hunter2');
            expect(redactSecrets(text), JSON.stringify(text)).toBe(`PASSWORD=${HIDDEN} next`);
            // the other passes' parts before the assignment and after it, one blank between
            const assignment = `PASSWORD="abc${bs}"hunter2" next`;
            for (const said of [`${inside} ${assignment}`, `${assignment} ${inside}`]) {
                const hidden = redactSecrets(said);
                expect(hidden, said).not.toContain('hunter2');
                expect(hidden.includes(`PASSWORD=${HIDDEN} next`), said).toBe(true);
            }
        }
        expect(redactSecrets(`PASSWORD="abc${bs}"hunter2" next`)).toBe(`PASSWORD=${HIDDEN} next`);
        // a header that stands alone is still hidden as a header, and so is one with an escaped blank in its value
        expect(redactSecrets('authorization=Bearer hunter2')).toBe(`authorization: ${HIDDEN}`);
        expect(redactSecrets(`authorization=two${bs} words`)).not.toContain('words');
        expect(redactSecrets(`curl -H "X-Key: abc${bs}"hunter2" https://x.test`)).not.toContain('hunter2');
        expect(redactSecrets(`curl -H "X-Key: abc${bs}"hunter2" https://x.test`)).toContain('https://x.test');
        // an escaped blank in a header's value is part of the value
        expect(redactSecrets(`Authorization: Bearer two${bs} words next`)).not.toContain('words');
        expect(redactSecrets(`Authorization: Bearer two${bs} words next`)).toBe(`Authorization: ${HIDDEN} next`);
        // a long base64 run that ends in `=` is a secret whole: its name is not left behind as an assignment's
        expect(redactSecrets('sent dXNlcjpzZWNyZXRwYXNzd29yZDEyMzQ1Njc4OTA= to the service')).toBe(`sent ${HIDDEN} to the service`);
    });

    it('ends a comment at its physical line even when the line ends in a continuation: what follows is a line of its own, with its own quotes', () => {
        // Each of these is a script Bash accepts whole (found by the differential test): a comment that ends in a backslash is not joined to the next line, so a
        // quote or a `$(` that opens there still opens, and a `)` after it is inside it
        for (const text of [
            'PASSWORD=$(#\\\n $\' ( ; echo $(# )\n hunter2) && echo hunter2\n\necho a\\ #b )\n$\'!x[[)',
            'PASSWORD=$(#$(ifesac cat\\\n <<EOF\nz )\nEOF\n\n\n(print\\\nf ok)# hunter2 )\necho $#)',
            'PASSWORD=$(x\\\n && # && echo \\\n$(# )\n hunter\\\n2) ; echo \'hunter2 )\')',
            'PASSWORD=$(  # $\' echo \')\'; ec\\\nho $((1 + 2)) cat <<EOF\nz )\nEO\\\nF\n\n hunter2 echo ${a[1]})',
            'PASSWORD=$(x #  ;&x ; ech\\\no $(# )\n hunter2) ; echo hunter2\n\ncat <<-\'EOF\'\n	z )\n	EOF\n)',
        ]) {
            expect(redactSecrets(text), JSON.stringify(text)).not.toContain('hunter2');
        }
        expect(redactSecrets("PASSWORD=$(#\\\n $' ) hunter2 '; echo a) next")).toBe(`PASSWORD=${HIDDEN} next`);
    });

    it('reads `$((` as arithmetic as well as a command: in arithmetic a `#`, a `<<` and a `case` are nothing, and only the parentheses count', () => {
        const bs = '\\';
        for (const text of [
            'PASSWORD=$(! ; x $((;# ( cat <<E\\\nOF\nz )\n\\\nEOF\n\n)) hunter2 \nprintf \'%s\' x)',
            `PASSWORD=$((1 + (2 * 3)) + 4) next`,
            `PASSWORD=$(echo $((;# ( x )) ; printf hunter2) next`,
            `PASSWORD=$((16#ff + 1)) next`,
            `PASSWORD=$(echo $(( 1 + 2 )) ${bs}${'\n'}# ) ; echo hunter2) next`,
        ]) {
            expect(redactSecrets(text), JSON.stringify(text)).not.toContain('hunter2');
        }
        expect(redactSecrets('PASSWORD=$((1 + (2 * 3)) + 4) next')).toBe(`PASSWORD=${HIDDEN} next`);
        expect(redactSecrets('PASSWORD=$((16#ff + 1)) next')).toBe(`PASSWORD=${HIDDEN} next`);
        // the same text read as a command (a subshell in a substitution) is still read as one
        expect(redactSecrets('PASSWORD=$((echo a) ; echo b) next')).toBe(`PASSWORD=${HIDDEN} next`);
        expect(redactSecrets('PASSWORD=$((echo a # x\nprintf hunter2) ; echo b) next')).toBe(`PASSWORD=${HIDDEN} next`);
    });

    it('does not read a `#` as a comment where it is not one: in quotes, `$#`, `${#x}`, in the middle of a word', () => {
        const cases: Array<[string, string]> = [
            ["PASSWORD=$(printf '%s' '# )' hunter2) next", `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=$(printf "# (" hunter2) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=$(echo $# hunter2) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=$(echo ${#x} hunter2) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=$(echo a#b hunter2) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=$((16#ff + 1)) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=abc#def next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=#abc next', `PASSWORD=${HIDDEN} next`],
        ];
        for (const [text, hidden] of cases) {
            expect(redactSecrets(text), text).toBe(hidden);
            expect(redactSecrets(text), text).not.toContain('hunter2');
        }
    });

    it('hides the rest of the text where the end of the value cannot be told: a here-document, a `case` pattern', () => {
        for (const text of [
            'PASSWORD=$(cat <<EOF\nx )\nhunter2\nEOF\n) next',
            "PASSWORD=$(cat <<-'EOF'\n\tx )\n\thunter2\n\tEOF\n) next",
            'PASSWORD=$(cat <<EOF)',
            'PASSWORD=`cat <<EOF\nx `\nhunter2\nEOF\n` next',
            'PASSWORD=$(case $x in a) printf hunter2 ;; esac) next',
            'PASSWORD=$(case "$x" in (a) printf hunter2 ;; *) true ;; esac) next',
        ]) {
            expect(redactSecrets(text), text).toBe(`PASSWORD=${HIDDEN}`);
        }
        // a here-string is no here-document, and a word that only contains `case` is no case
        expect(redactSecrets("PASSWORD=$(cat <<< 'x ) y') next")).toBe(`PASSWORD=${HIDDEN} next`);
        expect(redactSecrets('PASSWORD=$(echo showcase suitcase) next')).toBe(`PASSWORD=${HIDDEN} next`);
    });

    it('reads a backslash before a line break, an ANSI-C quote and an array as part of the value', () => {
        const cases: Array<[string, string]> = [
            ['PASSWORD=ab\\\ncd hunter2 next', `PASSWORD=${HIDDEN} hunter2 next`],
            ["PASSWORD=$'it\\'s hunter2' next", `PASSWORD=${HIDDEN} next`],
            ["PASSWORD=$'a\\nb c' next", `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=(hunter2 other) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=(a "b c" $(echo d)) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=$(echo a \\\n hunter2) next', `PASSWORD=${HIDDEN} next`],
        ];
        for (const [text, hidden] of cases) expect(redactSecrets(text), text).toBe(hidden);
        expect(redactSecrets("PASSWORD=$'it\\'s hunter2' next")).not.toContain('hunter2');
        expect(redactSecrets('PASSWORD=(hunter2 other) next')).not.toContain('other');
    });

    it('keeps what follows an arithmetic expansion that shifts (`<<` is a shift there, not a here-document), and still reads a subshell that begins with parentheses as a command', () => {
        const cases: Array<[string, string]> = [
            ['PASSWORD=$((1 << 2)) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=$((1<<2)) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=$((x << y)) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=$((1 + (2 << 3))) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD="$((1 << 2)) hunter2" next', `PASSWORD=${HIDDEN} next`],
            // not arithmetic: the first `)` that closes is not followed by another, so it is a command substitution with a subshell
            ['PASSWORD=$((echo a) | cat) next', `PASSWORD=${HIDDEN} next`],
            ['PASSWORD=$((a)+(b)) next', `PASSWORD=${HIDDEN} next`],
            // a here-document in a subshell still runs to the end, as before
            ['PASSWORD=$((cat <<EOF\nx ) y\nEOF\n) ) next', `PASSWORD=${HIDDEN}`],
        ];
        for (const [text, hidden] of cases) expect(redactSecrets(text), text).toBe(hidden);
    });

    it('does one bounded amount of work for a value made of expansions inside expansions inside quotes, and hides the rest of it', () => {
        // every level reads what is inside it twice (as arithmetic, which does not fit, then as a command): without one budget across both, each level doubles the work
        const level = (depth: number): string => (depth === 0 ? 'z' : `$(( "${level(depth - 1)}" ) x)`);
        const text = `PASSWORD=${level(22)} next`;
        const began = Date.now();
        const out = redactSecrets(text);
        expect(Date.now() - began).toBeLessThan(250);
        // the end cannot be told: all of it is hidden
        expect(out).toBe(`PASSWORD=${HIDDEN}`);
        // and a stream-sized value of that kind is as quick
        const long = `PASSWORD=${level(150)}`;
        const startedLong = Date.now();
        expect(redactSecrets(long)).toBe(`PASSWORD=${HIDDEN}`);
        expect(Date.now() - startedLong).toBeLessThan(250);
        // ordinary shallow nesting keeps what follows
        expect(redactSecrets(`PASSWORD=${level(2)} next`)).toBe(`PASSWORD=${HIDDEN} next`);
    });

    it('hides all of the login of a URL when a header begins inside it and goes on past it, and leaves a standalone URL and header as they were said', () => {
        const url = 'https://alice:Authorization=demo-value-xyz@host.test/this/is/a/long/path';
        const out = redactSecrets(url);
        expect(out).not.toContain('alice');
        expect(out).not.toContain('demo-value');
        expect(out).toBe(HIDDEN);
        expect(redactSecrets('go to https://alice:demo-value-xyz@host.test/x now')).toBe(`go to https://${HIDDEN}@host.test/x now`);
        expect(redactSecrets('Authorization: Bearer demo-value-xyz')).toBe(`Authorization: ${HIDDEN}`);
        expect(redactSecrets('https://alice:Bearer abcdefgh1234@host.test/x/y')).not.toContain('abcdefgh1234');
    });

    it('does not let a backslash at the end of a comment continue it: the line after is a line of its own, and an assignment on it is hidden', () => {
        expect(redactSecrets('# note!\\\nPASSWORD=demo-value')).toBe(`# note!\\\nPASSWORD=${HIDDEN}`);
        expect(redactSecrets('echo hi # c\\\nPASSWORD=demo-value next')).toBe(`echo hi # c\\\nPASSWORD=${HIDDEN} next`);
        expect(redactSecrets('echo hi # c\\\nPASSWORD=demo-value next')).not.toContain('demo-value');
        // a real continuation is still taken out, in a name too, and a # in a quote, in `$#` or after a word is no comment
        expect(redactSecrets('PASS\\\nWORD=demo-value next')).toBe(`PASSWORD=${HIDDEN} next`);
        expect(redactSecrets("echo '# x\\\n' PASSWORD=demo-value")).toBe(`echo '# x\\\n' PASSWORD=${HIDDEN}`);
        // `#` in `$#` or inside a word begins no comment: the backslash and the line break there are a continuation, which joins the lines as Bash does
        expect(redactSecrets('echo $# \\\nPASSWORD=demo-value next')).not.toContain('demo-value');
        expect(redactSecrets('echo a#b \\\nPASSWORD=demo-value next')).not.toContain('demo-value');
    });

    it('also hides it where the computer says why it could not go on, and in a label', () => {
        expect(whyOf('It refused me: PASSWORD=two\\ words [[failed]]')).not.toContain('words');
        expect(safeStepLabel('Signing in with PASSWORD=two\\ words now')).toBe(`Signing in with PASSWORD=${HIDDEN} now`);
    });
});

describe('a command given by its path, or by a terminal tool, is never shown', () => {
    it('says a command that starts with a path as a plain description, whatever follows', () => {
        for (const command of ['/usr/bin/python3 login.py alice hunter2', './run.sh alice hunter2', '~/bin/login alice hunter2', '../tools/login alice hunter2', 'cd /tmp; /opt/app/login alice hunter2', '/usr/bin/python3 login.py alice hunter2 + 2 commands']) {
            expect(looksLikeCommand(command), command).toBe(true);
            expect(safeStepLabel(command), command).toMatch(new RegExp(`^${PLAIN_STEP}( \\+ \\d+ commands)?$`));
            noSecret(safeStepLabel(command));
        }
        expect(safeStepLabel('/usr/bin/python3 login.py alice hunter2 + 2 commands')).toBe(`${PLAIN_STEP} + 2 commands`);
    });

    it('keeps an ordinary description that only mentions a path or a slash', () => {
        for (const label of ['Opening the file at /home/user/notes', 'Reading and/or editing the form', 'Opening https://example.test/account', 'Typing 12/05/2026 in the date box']) {
            expect(looksLikeCommand(label), label).toBe(false);
            expect(safeStepLabel(label), label).toBe(label);
        }
    });

    it('says a terminal tool’s label as a plain description even when it reads like a sentence, and keeps a browser tool’s label', () => {
        expect(safeStepLabel('login alice hunter2', 'terminal')).toBe(PLAIN_STEP);
        expect(safeStepLabel('login alice hunter2 + 3 commands', 'shell')).toBe(`${PLAIN_STEP} + 3 commands`);
        expect(safeStepLabel('Opening the form', 'browser')).toBe('Opening the form');
        const terminal = runnerEventOf(JSON.stringify({ type: 'tool', state: 'started', tool: 'terminal', label: 'login alice hunter2' }));
        expect(terminal).toMatchObject({ type: 'tool', label: PLAIN_STEP });
        const path = runnerEventOf(JSON.stringify({ type: 'tool', state: 'started', tool: 'browser', label: '/usr/bin/python3 login.py alice hunter2' }));
        expect(path).toMatchObject({ type: 'tool', label: PLAIN_STEP });
        noSecret(JSON.stringify([terminal, path]));
    });
});

describe('hiding secrets in any text', () => {
    it('hides an Authorization header, a Bearer token, and a header given to a command', () => {
        expect(redactSecrets('Authorization: Bearer hunter2')).toBe(`Authorization: ${HIDDEN}`);
        expect(redactSecrets('authorization=Bearer hunter2')).toBe(`authorization: ${HIDDEN}`);
        expect(redactSecrets('sent Bearer hunter2abc to the service')).toBe(`sent Bearer ${HIDDEN} to the service`);
        expect(redactSecrets("curl -H 'X-Api-Key: hunter2' https://x.test")).toBe(`curl -H ${HIDDEN} https://x.test`);
        expect(redactSecrets('curl --header "Cookie: session=hunter2" https://x.test')).toBe(`curl --header ${HIDDEN} https://x.test`);
        expect(redactSecrets('curl -H "Authorization: Bearer hunter2" https://x.test')).not.toContain('hunter2');
    });

    it('hides the value of an assignment, and of a query parameter, and keeps the name', () => {
        expect(redactSecrets(`T=${KEY} run`)).toBe(`T=${HIDDEN} run`);
        expect(redactSecrets('KEY="a b c" TOKEN=\'x y\' run')).toBe(`KEY=${HIDDEN} TOKEN=${HIDDEN} run`);
        expect(redactSecrets('https://x.test/path?token=hunter2&page=2')).toBe(`https://x.test/path?token=${HIDDEN}&page=${HIDDEN}`);
    });

    it('hides credentials in a URL, with or without a password, and nothing after the @', () => {
        expect(redactSecrets('https://user:hunter2@example.test/a/b')).toBe(`https://${HIDDEN}@example.test/a/b`);
        expect(redactSecrets('git clone https://ghp_abcdefghijklmnopqrstuvwxyz0123456789@github.com/x/y')).toBe(`git clone https://${HIDDEN}@github.com/x/y`);
        expect(redactSecrets('mail me at someone@example.test')).toBe('mail me at someone@example.test');
    });

    it('hides a key by its shape wherever it stands: a job key, a provider key, a JWT, a long base64 or hex run', () => {
        expect(redactSecrets(`the key is ${KEY}.`)).toBe(`the key is ${HIDDEN}.`);
        expect(redactSecrets('sk-live-abcdefghijklmnop1234')).toBe(HIDDEN);
        expect(redactSecrets('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r')).toBe(HIDDEN);
        expect(redactSecrets('dXNlcjpzZWNyZXRwYXNzd29yZDEyMzQ1Njc4OTA=')).toBe(HIDDEN);
        expect(redactSecrets('a3f9c2e17b4d8a60f1e2d3c4b5a69788')).toBe(HIDDEN);
    });

    it('leaves ordinary words, numbers, dates and short ids alone', () => {
        for (const text of ['Booked the visa appointment for 12 December at 10:30', 'Order 48213 is confirmed', 'internationalization-and-localization-guidelines', 'job-1 brick-1', 'See https://example.test/visa/apply']) {
            expect(redactSecrets(text), text).toBe(text);
        }
    });
});

describe('what leaves the runner', () => {
    const JOB: RunnableJob = { jobId: 'job-1', botId: 'brick-1', title: 'Visa form', brief: null, writes: false, hasTurn: false };
    const stream = (events: RunnerEvent[]): TurnOpened => ({ ok: true, events: (async function* () { for (const event of events) yield event; })() });
    const rig = (turns: RunnerEvent[][], warn = vi.fn()) => {
        const actions: Array<Record<string, unknown>> = [];
        const orbit: RunnerOrbit = {
            running: async () => [JOB],
            job: async () => ({ status: 'running', control: 'brick' }),
            action: async (_b, _j, body) => (actions.push(body), { ok: true }),
            prepare: async () => ({ ok: true }),
            turn: async () => stream(turns.shift() ?? []),
            stream: async () => stream(turns.shift() ?? []),
            cancel: async () => undefined,
        };
        const runner = createComputerRunner({ orbit, relayUrl: 'https://bot-server.example.test', sleep: async () => undefined, log: { warn, error: vi.fn(), info: vi.fn() }, timing: { waitMs: 0, progressMs: 0, reconnectMs: [0], prepareMs: [0] } });
        return { actions, run: async () => { await runner.tick(); await runner.idle(); }, warn };
    };

    it('sends Orbit a plain description for a step that is a raw command with the job’s key in it', async () => {
        const { actions, run } = rig([
            [
                { type: 'created', id: 'r', sessionId: 's' },
                { type: 'tool', state: 'started', tool: 'terminal', label: RAW },
                { type: 'tool', state: 'completed', tool: 'terminal' },
                { type: 'completed', outputText: '[[done]]', usage: null },
            ],
        ]);
        await run();
        const labels = actions.filter((a) => a.action === 'progress').map((a) => a.label);
        expect(labels.length).toBeGreaterThan(0);
        expect(new Set(labels)).toEqual(new Set([`${PLAIN_STEP} + 7 commands`]));
        noSecret(JSON.stringify(actions));
    });

    it('sends nothing secret in the sentence the computer gave for why it could not go on', async () => {
        const words = `I ran T=${KEY} curl -H "Authorization: Bearer ${KEY}" https://user:hunter2@x.test and it refused me. [[failed]]`;
        expect(whyOf(words)).not.toContain(KEY);
        expect(whyOf(words)).not.toContain('hunter2');
        const { actions, run } = rig([[{ type: 'created', id: 'r', sessionId: 's' }, { type: 'completed', outputText: words, usage: null }]]);
        await run();
        const finish = actions.find((a) => a.action === 'finish');
        expect(finish).toMatchObject({ outcome: 'failed', cause: 'agent' });
        noSecret(JSON.stringify(actions));
    });

    it('logs nothing secret when a failure carries an address or a header in its message', async () => {
        const warn = vi.fn();
        const orbit: RunnerOrbit = {
            running: async () => [JOB],
            job: async () => ({ status: 'running', control: 'brick' }),
            action: async () => {
                throw new Error(`Request to https://user:hunter2@orbit.example.test failed with Authorization: Bearer ${KEY}`);
            },
            prepare: async () => ({ ok: true }),
            turn: async () => stream([{ type: 'created', id: 'r', sessionId: 's' }, { type: 'completed', outputText: '[[done]]', usage: null }]),
            stream: async () => stream([]),
            cancel: async () => undefined,
        };
        const runner = createComputerRunner({ orbit, relayUrl: 'https://bot-server.example.test', sleep: async () => undefined, log: { warn, error: vi.fn(), info: vi.fn() }, timing: { waitMs: 0, progressMs: 0, reconnectMs: [0], prepareMs: [0] } });
        await runner.tick();
        await runner.idle();
        expect(warn).toHaveBeenCalled();
        noSecret(JSON.stringify(warn.mock.calls));
        expect(JSON.stringify(warn.mock.calls)).toContain(HIDDEN);
    });

    it('hides it already where the stream is read: a step’s label, a tool error and a failure message', () => {
        const tool = runnerEventOf(JSON.stringify({ type: 'tool', state: 'started', tool: 'terminal', label: RAW, error: `curl failed: Authorization: Bearer ${KEY}` }));
        expect(tool).toMatchObject({ type: 'tool', label: `${PLAIN_STEP} + 7 commands` });
        noSecret(JSON.stringify(tool));
        const failed = runnerEventOf(JSON.stringify({ type: 'failed', code: 'model_error', message: `401 for https://user:hunter2@x.test with key ${KEY}` }));
        expect(failed).toMatchObject({ type: 'failed', code: 'model_error' });
        noSecret(JSON.stringify(failed));
    });
});

describe('an assignment that keeps its name', () => {
    it('hides the whole part when the name is itself a known secret: a key, a token or a login that is used as a variable name', () => {
        for (const [text, secret] of [
            ['ghp_abcdefghijklmnopqrstuvwxyz0123456789=hello world', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'],
            ['cjt_abcdefghij=1 tail', 'cjt_abcdefghij'],
            ['run sk_live=1 xoxb-1234567890-abcdef2=value', 'xoxb-1234567890-abcdef2'],
        ] as const) {
            const out = redactSecrets(text);
            expect(out, text).not.toContain(secret);
            expect(out, text).toContain(HIDDEN);
        }
        expect(redactSecrets('ghp_abcdefghijklmnopqrstuvwxyz0123456789=hello world')).toBe(`${HIDDEN} world`);
        expect(redactSecrets('cjt_abcdefghij=1 tail')).toBe(`${HIDDEN} tail`);
    });

    it('keeps the name of an ordinary assignment (a plain name, a secret only in its value)', () => {
        expect(redactSecrets('TOKEN=abc next')).toBe(`TOKEN=${HIDDEN} next`);
        expect(redactSecrets('PASSWORD=hunter2 next')).toBe(`PASSWORD=${HIDDEN} next`);
        // a known secret in the VALUE: the name stays, the value goes
        expect(redactSecrets('X=ghp_abcdefghijklmnopqrstuvwxyz0123456789 next')).toBe(`X=${HIDDEN} next`);
        expect(redactSecrets('curl -H "Cookie: a=b" -d MODE=fast url')).toContain('MODE=');
    });
});

describe('a part of the original text that the replacement copies is never a secret', () => {
    const bs = '\\';

    it('hides an assignment whose name is a known key only once its continuation lines are joined (a key split across a shell line continuation), and keeps an ordinary continued name', () => {
        // the pieces are no key on their own in the text as it was written: joined, the name is one
        const split = `cjt_abc${bs}\ndefghi=value-here next`;
        const out = redactSecrets(split);
        expect(out).not.toContain('cjt_abcdefghi');
        expect(out).not.toContain('defghi');
        expect(out).not.toContain('value-here');
        expect(out).toContain(' next');
        expect(redactSecrets(`AKIA${bs}\nABCDEFGHIJKLMNOP=x`)).not.toContain('AKIAABCDEFGHIJKLMNOP');
        expect(redactSecrets(`ghp_abcdefghij${bs}\nklmnopqrstuvwxyz0123=x`)).not.toMatch(/ghp_abcdefghijklmnopqrstuvwxyz0123/);
        // a long opaque run, split
        const opaque = `${'a1'.repeat(10)}${bs}\n${'b2'.repeat(10)}=x`;
        expect(redactSecrets(opaque)).not.toMatch(/a1a1a1a1a1a1a1a1a1a1b2/);
        // ordinary names that run across a continuation are kept
        expect(redactSecrets(`PASS${bs}\nWORD=hunter2 next`)).toBe(`PASSWORD=${HIDDEN} next`);
        expect(redactSecrets(`PASSWORD${bs}\n=hunter2`)).toBe(`PASSWORD=${HIDDEN}`);
        expect(redactSecrets(`API_${bs}\nMODE=fast`)).toBe(`API_MODE=${HIDDEN}`);
    });

    it('hides a URL whose scheme is itself the shape of a key (`sk-…://user:pw@host`): the scheme is not copied into what is said', () => {
        for (const text of [
            'sk-abcdefghijklmnop://user:pw@host.test/x',
            'curl sk-abcdefghijklmnop://user:pw@host.test/x',
            `${'a1'.repeat(20)}://user:pw@host.test/x`,
        ]) {
            const out = redactSecrets(text);
            expect(out, text).not.toMatch(/sk-abcdefghijklmnop|a1a1a1a1a1a1a1a1a1a1/);
            expect(out, text).not.toContain('pw');
            expect(out, text).toContain(HIDDEN);
        }
        // ordinary schemes stay
        expect(redactSecrets('https://user:pw@host.test/x')).toBe(`https://${HIDDEN}@host.test/x`);
        expect(redactSecrets('ftp+ssh://user:pw@host.test')).toBe(`ftp+ssh://${HIDDEN}@host.test`);
        expect(redactSecrets('git clone https://ghp_abcdefghijklmnopqrstuvwxyz0123456789@github.com/x/y')).toBe(`git clone https://${HIDDEN}@github.com/x/y`);
    });

    it('does the same for a header name, a flag or a bearer word that another secret touches: whatever a replacement copies is checked against every other secret found', () => {
        // a key in the name position of an assignment still hides the assignment as a whole
        expect(redactSecrets('sk-abcdefghijklmnop=value next')).not.toContain('sk-abcdefghijklmnop');
        expect(redactSecrets('Authorization: Bearer hunter2')).toBe(`Authorization: ${HIDDEN}`);
        expect(redactSecrets('authorization=Bearer hunter2')).toBe(`authorization: ${HIDDEN}`);
        expect(redactSecrets('curl -H "X-Key: abc" url')).toBe(`curl -H ${HIDDEN} url`);
        expect(redactSecrets('sent Bearer hunter2abc to the service')).toBe(`sent Bearer ${HIDDEN} to the service`);
    });
});

describe('the sign-in token shape (eyJ…) is read in straight-line time and still hides a real token', () => {
    const SIZE = 65_536;
    const repeated = (unit: string) => unit.repeat(Math.ceil(SIZE / unit.length)).slice(0, SIZE);
    // Every text below is made of `eyJ` starts, most of which never make a token: each start used to read to the end of the run before it found no dot (a quadratic read: 64K characters took about 1.6 s).
    // `none` says that no token is in the text at all; the others hold some (a part of one run or another is a token, and is hidden)
    const shapes: Array<[string, string, boolean]> = [
        ['eyJ- over and over', repeated('eyJ-'), true],
        ['eyJ with eight letters and a dash, over and over', repeated('eyJabcdefgh-'), true],
        ['one header and a dot, then eyJ- over and over', `eyJabcdefgh.${repeated('eyJ-')}`, true],
        ['two parts and a dot, then eyJ- over and over', `eyJabcdefgh.abcdefgh.${repeated('eyJ-')}`, false],
        ['a header and a dot, then a long run of eyJ-, over and over', repeated(`eyJabcdefgh.${'eyJ-'.repeat(2000)}`), false],
        ['a dot every 400 characters', repeated(`eyJ${'a'.repeat(400)}.`), false],
        ['a dot every 7,000 characters', repeated(`eyJ${'a'.repeat(7000)}.`), false],
        ['a dot every 20 characters', repeated(`eyJ${'a'.repeat(20)}.`), false],
    ];

    it.each(shapes)('is read in straight-line time: %s', (_name, text, none) => {
        const began = Date.now();
        const found = jwtRanges(text);
        expect(text.match(KNOWN_TOKENS)).toBeNull();
        // (a shared CI runner is several times slower than a laptop; the quadratic read was about ten times over this)
        expect(Date.now() - began).toBeLessThan(300);
        if (none) expect(found).toEqual([]);
        const readBegan = Date.now();
        redactSecrets(text);
        expect(Date.now() - readBegan).toBeLessThan(1500);
    });

    it('hides a token whole whatever the size of its parts: a header that carries a certificate chain, and a signature as long as a key (CodeRabbit on #2208)', () => {
        const part = (size: number) => 'Ab1_-'.repeat(Math.ceil(size / 5)).slice(0, size);
        const jwt = (header: number, payload: number, signature: number) => `eyJ${part(header)}.${part(payload)}.${part(signature)}`;
        for (const [header, payload, signature] of [[600, 300, 342], [4000, 300, 342], [20_000, 9000, 342], [37, 300, 2049], [37, 300, 2050], [37, 300, 20_000], [37, 20_000, 20_000]]) {
            const token = jwt(header, payload, signature);
            expect(redactSecrets(`the token ${token} failed`), `${header}/${payload}/${signature}`).toBe(`the token ${HIDDEN} failed`);
            expect(jwtRanges(`x ${token} y`), `${header}/${payload}/${signature}`).toEqual([[2, 2 + token.length]]);
        }
        // not even the last letters of a long signature are left
        expect(redactSecrets(`eyJabcdefgh.abcdefgh.${'a'.repeat(2048)}bc`)).toBe(HIDDEN);
    });

    it('finds the same tokens the pattern with no top size found (a 20,000 character random text over the token alphabet)', () => {
        const OLD = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
        let seed = 12345;
        const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
        const pieces = ['eyJ', 'eyJabcdefgh', '.', '.', '-', '_', 'abcdefgh', 'a', ' ', 'x', 'eyJ-', '1234'];
        for (let round = 0; round < 300; round++) {
            let text = '';
            for (let i = 0; i < 60; i++) text += pieces[Math.floor(next() * pieces.length)];
            const expected = [...text.matchAll(OLD)].map((found) => [found.index!, found.index! + found[0].length]);
            const got = jwtRanges(text);
            // every token the pattern finds is found, at the same place
            for (const range of expected) expect(got, text).toContainEqual(range);
            // what else is found is a payload and signature behind a dot (`key.eyJ….sig`), nothing more
            for (const [start, end] of got) {
                if (expected.some(([from, to]) => from === start && to === end)) continue;
                expect(text.slice(start, end), text).toMatch(/^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/);
                expect(text[start - 1], text).toBe('.');
            }
        }
    });

    it('still hides a real token, with a header, a payload and a signature of the sizes real ones have', () => {
        const part = (size: number) => 'Ab1_-'.repeat(Math.ceil(size / 5)).slice(0, size);
        const jwt = (header: number, payload: number, signature: number) => `eyJ${part(header)}.${part(payload)}.${part(signature)}`;
        expect(redactSecrets('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r')).toBe(HIDDEN);
        for (const [header, payload, signature] of [[37, 300, 342], [100, 4000, 683], [400, 8000, 2000]]) {
            const token = jwt(header, payload, signature);
            expect(redactSecrets(`the token ${token} failed`), `${header}/${payload}/${signature}`).toBe(`the token ${HIDDEN} failed`);
        }
        // a token that follows a long run of starts that were never one is found too
        expect(redactSecrets(`${'eyJ-'.repeat(5000)} then ${jwt(37, 300, 342)} end`)).toContain(' end');
        expect(redactSecrets(`${'eyJ-'.repeat(5000)} then ${jwt(37, 300, 342)} end`)).not.toContain('Ab1_-Ab1_-');
    });
});

describe('redactSecrets reads long texts in straight-line time (the same parts hidden as before)', () => {
    const SIZE = 65_536;
    const repeated = (unit: string) => unit.repeat(Math.ceil(SIZE / unit.length)).slice(0, SIZE);
    // Each of these used to take from about 0.4 to 1.2 s for 64K characters (every letter of a run started a try that read the whole run; every assignment was set against every quoted part): the work grew with the square of the text
    const units = ['a.', 'sk-', 'xoxb-', 'a://', 'a=b&', 'a=b;', 'a=b ', '?a=b&', 'eyJ-', 'eyJabcdefgh-', 'x://a:', 'https://a@', 'a="b" ', "a='b' c=d "];

    it.each(units)('64K characters of %j', (unit) => {
        const began = Date.now();
        redactSecrets(repeated(unit));
        // (a shared CI runner is several times slower than a laptop; the square-law read was several times over this)
        expect(Date.now() - began).toBeLessThan(250);
    });

    it('an assignment inside a quoted header ends with the header, and what follows it is read for assignments of its own, among many headers', () => {
        // the header goes, its assignment ends with it, and the assignment after it is an assignment like any other
        expect(redactSecrets("-H 'X: a=b' c=d e")).toBe(`-H ${HIDDEN} c=${HIDDEN} e`);
        const many = "-H 'X: a=b' c=d ".repeat(2000);
        expect(redactSecrets(many)).toBe(`-H ${HIDDEN} c=${HIDDEN} `.repeat(2000));
    });

    it('does not leave a secret showing after a quoted header (the quote that closes the header is not one that opens a value)', () => {
        expect(redactSecrets("-H 'X: a=b' PASSWORD=hunter2")).toBe(`-H ${HIDDEN} PASSWORD=${HIDDEN}`);
        expect(redactSecrets('-H "Cookie: a=b; c=d" PASSWORD=hunter2 next')).toBe(`-H ${HIDDEN} PASSWORD=${HIDDEN} next`);
        expect(redactSecrets("curl -H 'X: a=b' -H 'Y: c=d' T=cjt_8f3kQ2mZp0Lx9RtYvB4nWc7HdSa1JeUg https://h.test")).not.toContain('cjt_8f3k');
    });

    it('finds the login of a URL wherever its scheme begins, as before: after a dash, after digits, after a plus; an underscore in front of it does not hide it', () => {
        expect(redactSecrets('1.https://u:p@h.test/x')).toBe(`1.https://${HIDDEN}@h.test/x`);
        expect(redactSecrets('x-https://u:p@h.test')).toBe(`x-https://${HIDDEN}@h.test`);
        expect(redactSecrets('9-9+https://u:p@h')).toBe(`9-9+https://${HIDDEN}@h`);
        expect(redactSecrets('a.a.a.https://u:p@h')).toBe(`a.a.a.https://${HIDDEN}@h`);
        expect(redactSecrets('see https://u:p@h and ftp://a:b@c')).toBe(`see https://${HIDDEN}@h and ftp://${HIDDEN}@c`);
        expect(redactSecrets('_https://u:p@h.test/x')).toBe(`_https://${HIDDEN}@h.test/x`);
        expect(redactSecrets('curl _ftp://u:p@h.test/x')).toBe(`curl _ftp://${HIDDEN}@h.test/x`);
        expect(redactSecrets('https://noauth.test/x')).toBe('https://noauth.test/x');
        // a long run of scheme characters in front is read once, and the login after it is still hidden
        expect(redactSecrets(`${'a.'.repeat(30_000)}https://u:p@h.test`)).toBe(`${'a.'.repeat(30_000)}https://${HIDDEN}@h.test`);
    });

    it('a login ends at ? or # when no colon came before it, and a user:password login that holds them is still hidden (CodeRabbit on #2210)', () => {
        for (const text of ['https://host.test?alice@example.test', '_https://host.test?alice@example.test', 'https://host.test#alice@example.test', '_https://host.test#alice@example.test']) {
            expect(redactSecrets(text)).toBe(text);
        }
        expect(redactSecrets('https://user:pa?ss@host.test/x')).toBe(`https://${HIDDEN}@host.test/x`);
        expect(redactSecrets('_https://user:pa#ss@host.test/x')).toBe(`_https://${HIDDEN}@host.test/x`);
        expect(redactSecrets('https://alice:pw@host.test/x')).toBe(`https://${HIDDEN}@host.test/x`);
        expect(redactSecrets('https://token@host.test/x')).toBe(`https://${HIDDEN}@host.test/x`);
        expect(redactSecrets('https://:pw@host.test')).toBe(`https://${HIDDEN}@host.test`);
        // read in time on a long login that has no @
        const started = Date.now();
        redactSecrets(`https://${'a:'.repeat(30_000)}`);
        redactSecrets(`https://${'a?'.repeat(30_000)}`);
        expect(Date.now() - started).toBeLessThan(2000);
    });
});
describe('redactSecrets: what is glued to a header, and quoted assignments (Opus on #2210, L2 and L3)', () => {
    it('a quoted name inside a quoted header ends with the header: the assignments after it are still hidden (Opus M1 on #2210)', () => {
        expect(redactSecrets(`curl -H "X-Filter: 'q=1" -d x && DB_PASS=hunter2 psql 'host=h'`)).not.toContain('hunter2');
        expect(redactSecrets(`-H "X: 'a=b" PASSWORD=hunter2`)).toBe(`-H ${HIDDEN} PASSWORD=${HIDDEN}`);
        expect(redactSecrets(`curl --header='X: "a=b' && TOKEN=hunter2 run`)).not.toContain('hunter2');
        expect(redactSecrets(`-H "X: 'a=b" PASSWORD=hunter2 echo 'z'`)).not.toContain('hunter2');
        expect(redactSecrets(`curl -H 'X: "a=b' PASSWORD=hunter2`)).not.toContain('hunter2');
        // read in time, many of them in one text
        const started = Date.now();
        redactSecrets(`-H "X: ${"'a=b ".repeat(12_000)}" PASSWORD=x`);
        redactSecrets("export 'P=x'a".repeat(8000));
        redactSecrets("-H 'X: 'P=a ".repeat(5000));
        expect(Date.now() - started).toBeLessThan(3000);
    });

    it('text glued to the closing quote of a quoted assignment is part of the value and goes with it, the quote stays (Opus L1 on #2210)', () => {
        expect(redactSecrets("export 'PASSWORD=hun'ter2 next")).toBe(`export 'PASSWORD=${HIDDEN}' next`);
        expect(redactSecrets(`export "PASSWORD=hun"'ter2' next`)).not.toContain('ter2');
        expect(redactSecrets('export \'P=x\'"$(cat /tmp/pw)" next').includes('/tmp/pw')).toBe(false);
        // a quote that ends its word leaves what follows alone
        expect(redactSecrets("x 'P=secret' ok")).toBe(`x 'P=${HIDDEN}' ok`);
        expect(redactSecrets("x 'P=secret';echo hi")).toBe(`x 'P=${HIDDEN}';echo hi`);
    });

    it('quoted values and substitutions glued to a header are part of it, and a quote inside a substitution closes nothing (CodeRabbit on #2210)', () => {
        expect(redactSecrets(`curl -H 'X: a=b'PASSWORD="hunter2" --url x`)).toBe(`curl -H ${HIDDEN} --url x`);
        expect(redactSecrets(`curl -H 'X: a=b'PASS='w x y' ok`)).toBe(`curl -H ${HIDDEN} ok`);
        expect(redactSecrets(`curl -H 'X: a=b'T="a b"'c d' ok`)).toBe(`curl -H ${HIDDEN} ok`);
        expect(redactSecrets(`export "TOKEN=$(printf "%s" hunter2)" done`)).toBe(`export "TOKEN=${HIDDEN}" done`);
        expect(redactSecrets(`echo "P=$(echo "a b")" tail`)).toBe(`echo "P=${HIDDEN}" tail`);
        expect(redactSecrets(`curl -H "Cookie: 'A=b'done'" PASSWORD=hunter2`)).not.toContain('hunter2');
    });

    it('a value that opens thousands of substitutions inside one another is hidden, and does not throw', () => {
        for (const text of [`"P=$(`.repeat(10_000), `P="$(`.repeat(10_000), `P=$(`.repeat(10_000)]) {
            expect(() => redactSecrets(text)).not.toThrow();
            expect(redactSecrets(text)).not.toContain('$(');
        }
    });

    it('a $\'…\' string, a substitution or a backtick glued to a header is part of its word, and what follows it goes too (Opus L1, L2 on #2210)', () => {
        expect(redactSecrets(`curl -H 'X: a=b'$(cat pw)`)).toBe(`curl -H ${HIDDEN}`);
        expect(redactSecrets(`curl -H 'X: a'$(cat pw)hunter2 next`)).toBe(`curl -H ${HIDDEN} next`);
        expect(redactSecrets(`curl -H 'X: a'$(echo x)'hunter2 b' next`)).toBe(`curl -H ${HIDDEN} next`);
        expect(redactSecrets(`curl -H 'X: a'$(echo hunter2)`)).toBe(`curl -H ${HIDDEN}`);
        expect(redactSecrets('curl -H \'X: a\'`echo hunter2` next')).toBe(`curl -H ${HIDDEN} next`);
        expect(redactSecrets(`curl -H "Cookie: s=1"$'it\\'s' -d 'q' && curl -H 'X: y'"$PW"'hunter2 tail' next`)).toBe(`curl -H ${HIDDEN} -d 'q' && curl -H ${HIDDEN} next`);
        expect(redactSecrets(`curl -H 'X: a=b'$'pw\\'' | grep 'token text' && echo done`)).toBe(`curl -H ${HIDDEN} | grep 'token text' && echo done`);
        expect(redactSecrets(`curl -H 'X: a'$'x\\'' 'not secret here' TOKEN=hunter2`)).toBe(`curl -H ${HIDDEN} 'not secret here' TOKEN=${HIDDEN}`);
    });

    it('a header right after a line continuation with no blank before it still takes what is glued to it (Opus N1 on #2210)', () => {
        expect(redactSecrets("curl https://api/x\\\n-H 'X-Api-Key: k'hunter2 next")).not.toContain('hunter2');
        expect(redactSecrets("curl https://api/x \\\n-H 'X-Api-Key: k'hunter2 next")).not.toContain('hunter2');
        // a flag inside a word is no flag
        expect(redactSecrets("echo x-H 'a'b c")).toBe("echo x-H 'a'b c");
    });

    it('many deeply nested words share one work budget: the time stays in step with the size of the text (CodeRabbit on #2210)', () => {
        const level = (depth: number): string => (depth === 0 ? "'z'" : `$(( "${level(depth - 1)}" ) x)`);
        const started = Date.now();
        const header = redactSecrets(`-H 'X'${level(14)} `.repeat(1200));
        const assignment = redactSecrets(`P=${level(14)} `.repeat(1200));
        const quoted = redactSecrets(`"P=${level(14)}" `.repeat(1200));
        expect(Date.now() - started).toBeLessThan(2500);
        // when the budget runs out the rest is hidden, never shown
        for (const out of [header, assignment, quoted]) expect(out).not.toContain('x)');
    }, 60_000);

    it('a flag stuck to the end of a word is no flag, and the real header after it still takes what is glued to it (Opus L1 on #2210)', () => {
        for (const text of [
            `echo "x-H '" -H 'K: v'hunter2 next`,
            `echo 'x-H "' -H "K: v"hunter2 next`,
            `echo "a--header='" --header='K: v'hunter2 next`,
            `grep "foo-H '" log.txt; curl -H 'X-Api-Key: k'$(cat key)hunter2 https://api`,
            `echo "x-H '"; curl -H 'X-Api-Key: k'"hunter2 x" next`,
        ]) expect(redactSecrets(text)).not.toContain('hunter2');
        expect(redactSecrets('echo x-H \'a\'b c')).toBe('echo x-H \'a\'b c');
    });

    it('a header flag joined to other flags, quoted, joined to empty quotes, or followed directly by its value is still a header (Opus L2 on #2210)', () => {
        for (const text of [
            `curl -sH 'X-Api-Key: hunter2' next`,
            `curl -s -H'X-Api-Key: hunter2' next`,
            `curl -H'X: a'hunter2 next`,
            `curl '-H' 'K: v'hunter2 next`,
            `curl ""-H 'K: v'hunter2 next`,
            `curl "-H" "K: v"hunter2 next`,
        ]) expect(redactSecrets(text)).not.toContain('hunter2');
        expect(redactSecrets(`curl -sH 'X-Api-Key: hunter2' next`)).toBe(`curl -sH ${HIDDEN} next`);
        expect(redactSecrets(`curl -H "A: b" -H "C: d" url`)).toBe(`curl -H ${HIDDEN} -H ${HIDDEN} url`);
    });

    it('a run of empty quotes is read in straight-line time (Opus M2 on #2210)', () => {
        const started = Date.now();
        for (const text of ['""'.repeat(32_000), "''".repeat(32_000), `""''`.repeat(16_000), `Done. ${'""'.repeat(10_000)}`, '\\'.repeat(60_000)]) redactSecrets(text);
        expect(Date.now() - started).toBeLessThan(1500);
        // a flag with a few empty quotes in front of it is still a flag
        expect(redactSecrets(`curl ""''-H 'K: v'hunter2 next`)).not.toContain('hunter2');
    }, 60_000);

    it('a short flag that is not curl\'s is not a header flag, curl\'s flags joined to -H are (Opus L3 on #2210)', () => {
        expect(redactSecrets('grep -rH pattern file')).toBe('grep -rH pattern file');
        expect(redactSecrets('ls -dH dir')).toBe('ls -dH dir');
        expect(redactSecrets(`curl -sSLH 'X: hunter2'`)).toBe(`curl -sSLH ${HIDDEN}`);
        expect(redactSecrets(`curl -kvH 'X: hunter2' next`)).toBe(`curl -kvH ${HIDDEN} next`);
    });

    it('a header flag written with a backslash, $\'…\', quotes inside it, or empty quotes after it, and a value joined to it, is read (Opus L4 on #2210)', () => {
        for (const text of [
            `curl -"H" 'K: hunter2'`,
            `curl "-"H 'K: hunter2'`,
            `curl \\-H 'K: hunter2'`,
            `curl $'-H' 'K: hunter2'`,
            `curl -HX:hunter2 next`,
            `curl -sHX:hunter2 next`,
            `curl -H'' 'K: hunter2' next`,
            `curl -H"" 'K: hunter2' next`,
        ]) expect(redactSecrets(text)).not.toContain('hunter2');
        expect(redactSecrets(`curl -HX:hunter2 next`)).toBe(`curl -H ${HIDDEN} next`);
    });

    it('any number of empty quote pairs next to the header flag still leaves a header (Opus L5 on #2210)', () => {
        for (const pairs of [9, 12, 50, 1000]) {
            for (const pair of ['""', "''"]) {
                const run = pair.repeat(pairs);
                expect(redactSecrets(`curl ${run}-H 'K: hunter2' n`)).not.toContain('hunter2');
                expect(redactSecrets(`curl ${run}-H 'K: v'hunter2 n`)).not.toContain('hunter2');
                expect(redactSecrets(`curl -H${run} 'K: v'hunter2 n`)).not.toContain('hunter2');
                expect(redactSecrets(`curl -H${run} 'K: hunter2' n`)).not.toContain('hunter2');
            }
        }
        // a flag inside a word is still not a flag, however many empty pairs stand between
        expect(redactSecrets(`echo x${'""'.repeat(20)}-H 'a'b c`)).toBe(`echo x${'""'.repeat(20)}-H 'a'b c`);
        // read once: a long run of empty pairs, in front of, after or around a flag, takes time in step with its length
        const started = Date.now();
        for (const text of ['""'.repeat(100_000), `${"''".repeat(100_000)}-H 'K: v'hunter2 n`, `-H${'""'.repeat(100_000)}`, `${'""-H'.repeat(40_000)}`, `${"-H''".repeat(40_000)}`, `x${'""'.repeat(100_000)}-H 'a'b`]) redactSecrets(text);
        expect(Date.now() - started).toBeLessThan(3000);
    }, 60_000);

    it('a flag joined to a value is a header only when a header name and a colon follow it, so prose with -H: stays (Opus L6 on #2210; `-Hello:` cannot be told from a header name and stays hidden)', () => {
        for (const text of ['Use -H: it sets a header', 'Options: -s, -H: header, -v: verbose', 'see -Hx y: z']) expect(redactSecrets(text)).toBe(text);
        expect(redactSecrets('curl -HX-Api-Key:hunter2 next')).toBe(`curl -H ${HIDDEN} next`);
        expect(redactSecrets('curl -HAuthorization:hunter2 next')).toBe(`curl -H ${HIDDEN} next`);
    });

    it('a flag joined to a value that is a variable or holds other marks before the colon is a header (Opus L8 on #2210)', () => {
        for (const text of ['curl -H$NAME:hunter2 n', 'curl -H${NAME}:hunter2 n', 'curl -HX~K:hunter2 n', 'curl -HX+K:hunter2 n']) {
            const out = redactSecrets(text);
            expect(out, text).toBe(`curl -H ${HIDDEN} n`);
        }
        expect(redactSecrets('Use -H: it sets a header')).toBe('Use -H: it sets a header');
    });

    it('empty quote pairs in front of any spelling of the flag still leave a header, whatever follows the flag (Opus L9 on #2210)', () => {
        for (const run of ['', '""', "''", '""""',"''".repeat(9), '""'.repeat(30)]) {
            for (const flag of ['\\-H', '-"H"', '$\'-H\'', '\\-sH', "-'H'", '"-"H', '--header']) {
                for (const value of [" 'K: hunter2' n", " 'K: v'hunter2 n", ' "K: hunter2" n']) {
                    const text = `curl ${run}${flag}${value}`;
                    const out = redactSecrets(text);
                    expect(out, text).not.toContain('hunter2');
                    expect(out, text).not.toContain('ter2');
                }
            }
        }
        expect(redactSecrets(`echo x""\\-H 'a'b c`)).toBe(`echo x""\\-H 'a'b c`);
        const started = Date.now();
        for (const text of ['""\\'.repeat(100_000), `${'""$'.repeat(80_000)}`, `${'""\\$""'.repeat(40_000)}-H 'K: v'hunter2`]) redactSecrets(text);
        expect(Date.now() - started).toBeLessThan(3000);
    }, 60_000);

    it('a word that only looks like the header flag is no flag, so the real flag behind it still takes its value (Opus L11 on #2210)', () => {
        for (const text of ['curl ""$-H -H hunter2 n', 'curl ""\\$\'-H\' -H hunter2 n', 'curl \\ ""$\'-H\' -H hunter2 n', 'curl $-H -H hunter2 n', "curl \\$'-H' -H hunter2 n"]) {
            expect(redactSecrets(text), text).not.toContain('hunter2');
        }
    });

    it('chains of empty $"" pieces, and a $ before many empty pairs, in front of the flag leave a header (Opus L9 rest on #2210)', () => {
        const texts = ['curl $""$""-H \'K: hunter2\' n', 'curl ""$""$""-H \'K: hunter2\' n', 'curl $""\\-H \'K: hunter2\' n', 'curl ""$""$\'-H\' \'K: hunter2\' n', `curl $${"''".repeat(12)}-H 'K: v'hunter2 n`, `curl ${'$""'.repeat(30)}-H 'K: v'hunter2 n`];
        for (const text of texts) expect(redactSecrets(text), text).not.toContain('hunter2');
        const started = Date.now();
        for (const text of ['$""'.repeat(100_000), `${'""$'.repeat(60_000)}-H 'K: v'hunter2`, '$""\\'.repeat(50_000)]) redactSecrets(text);
        expect(Date.now() - started).toBeLessThan(3000);
    }, 60_000);

    it('a flag and its value in one quoted word, or a joined value with a quote in it, goes to the end of that word (Opus L10 on #2210)', () => {
        const texts = ['curl "-HX-Api-Key: hunter2" n', "curl '-HX-Key: hunter2' n", 'curl "-sHX-Key: hunter2" n', "curl -HX-Key:'a b'hunter2 n", "curl -H$NAME:$'K: hunter2' n", 'curl "-H X-Key: hunter2" n', "curl $'-HX-Key: hunter2' n"];
        for (const text of texts) {
            const out = redactSecrets(text);
            expect(out, text).not.toContain('hunter2');
            expect(out, text).not.toContain('ter2');
            expect(out.endsWith(' n'), text).toBe(true);
        }
        // a joined value is found after every spelling of the flag, empty quotes in front of it included (CodeRabbit on d3e27165b)
        const spellings = ['""-H', "''-H", '\\-H', "$'-H'", '-"H"', '""\\-H', '$""-H', '-sH', '""-sH'];
        for (const flag of spellings) {
            for (const value of ["X-Key:'a b'hunter2", 'X-Key:"a b"hunter2', "$NAME:$'K: hunter2'"]) {
                const text = `curl ${flag}${value} n`;
                const out = redactSecrets(text);
                expect(out, text).not.toContain('hunter2');
                expect(out, text).not.toContain('ter2');
                expect(out.endsWith(' n'), text).toBe(true);
            }
        }
        // a word that only holds a flag in a quote stays
        expect(redactSecrets('echo x"-H a" b')).toBe('echo x"-H a" b');
        const started = Date.now();
        for (const text of ['"-H a '.repeat(60_000), "-HX:'a ".repeat(60_000), '"-H '.repeat(60_000)]) redactSecrets(text);
        expect(Date.now() - started).toBeLessThan(3000);
    }, 60_000);

    it('an escaped blank in front of a flag makes it part of the word before it, and a long run of them is read in straight-line time (Opus M3 on #2210)', () => {
        expect(redactSecrets('echo x\\ -H=a b')).toBe('echo x\\ -H=a b');
        expect(redactSecrets('echo x\\\\ -H=a b')).toBe(`echo x\\\\ -H ${HIDDEN} b`.replace('-H ', '-H '));
        expect(redactSecrets("curl x\\ -H a -H 'K: v'hunter2 n")).not.toContain('hunter2');
        const started = Date.now();
        for (const unit of ['\\ -H=a', '\\ -HK:a', '\\ ""-H=a', "\\ -HK:'a'", ' -HK:\\', '=\\ -H', '\\ "-H', "\\ '-sH"]) redactSecrets(`x${unit.repeat(Math.ceil(200_000 / unit.length))}`);
        expect(Date.now() - started).toBeLessThan(3000);
    }, 60_000);

    it('a separate value that holds a quote and a blank, or a flag put together from quotes and backslashes, is hidden to the end of its word (Opus L13, L10 rest on #2210)', () => {
        const texts = [
            'curl -H X-Auth:"Token abc123secret" https://x n',
            "curl -H X-Api-Key:'key hunter2' n",
            "curl -H X:a$'b \\\\ hunter2' n",
            'curl --header=X-Key:"a hunter2" n',
            'curl -"HX: hunter2" n',
            'curl \\-"HX: hunter2" n',
            'curl "-"\'HX: hunter2\' n',
            "curl -'sHX: a b hunter2' n",
            "curl \"\"'-HX-Key: hunter2' n",
            'curl $\'\'"-HX: hunter2" n',
            "curl ''\"-H X: hunter2\" n",
            'curl -H\\ X:\\ hunter2 n',
        ];
        for (const text of texts) {
            const out = redactSecrets(text);
            expect(out, text).not.toContain('hunter2');
            expect(out, text).not.toContain('abc123secret');
            expect(out.endsWith(' n') || out.endsWith('https://x n'), text).toBe(true);
        }
        // words that only look like it stay
        for (const text of ['Use -H: to set a header', 'ls -lh /tmp: done', 'echo x"-H a" b c', "echo x'-H a' b"]) expect(redactSecrets(text), text).toBe(text);
        const started = Date.now();
        for (const unit of ['"-H ', "-H X:'", '-"H', "''\"-HX: ", '-H ', '-H\\ X:\\ ', "-H X:\"a ", '"-']) redactSecrets(unit.repeat(Math.ceil(200_000 / unit.length)));
        expect(Date.now() - started).toBeLessThan(3000);
    }, 60_000);

    it('the header reader takes a word once: runs of empty quotes and line continuations, in front of, inside and after a flag, are read in straight-line time (reader on #2210)', () => {
        const started = Date.now();
        for (const unit of ['""\\\n', '""$\\\n', '-""\\\n', '-\\\n', '$""\\\n', "-H''\\\n", '-H""-\\\n', '-s\\\n', '\\\n-H ']) redactSecrets(unit.repeat(Math.ceil(100_000 / unit.length)));
        // a read that took each of these starts to the end of the text would take seconds for each shape (5 s at this size); the reader takes under a second for all
        expect(Date.now() - started).toBeLessThan(4000);
        // a word that begins inside a run of empty quotes is the same word: the flag after the run is still found, however long the run
        expect(redactSecrets(`curl ${'""\\\n'.repeat(500)}-H 'K: hunter2' n`)).not.toContain('hunter2');
        expect(redactSecrets(`curl ${'$""'.repeat(3000)}-H 'K: hunter2' n`)).not.toContain('hunter2');
    }, 60_000);

    it('a header is found after text that holds a flag inside quotes, and a head too long to read hides its word (Opus H1, L16 on #2210)', () => {
        const before = ['curl -d "a -Hb"', 'git commit -m "add -H flag" && curl', 'git commit -m "add -H flag"; curl', "echo 'try -sH x' && curl", 'ls -lH && curl', 'grep -H "don\'t" f; curl', 'curl -d "x -H y -H" --data-raw "-H z"', 'curl -m "-H -H"'];
        for (const lead of before) {
            for (const header of ['-H "X-Api-Key: hunter2"', "-H 'X-Api-Key: hunter2'", '--header "X-Api-Key: hunter2"', '-HX-Api-Key:hunter2']) {
                const text = `${lead} ${header} https://x n`;
                expect(redactSecrets(text), text).not.toContain('hunter2');
            }
        }
        // (the flag-like word inside the quote and the real header overlap, so what is between them goes with them: no more than that)
        expect(redactSecrets('curl -d "a -Hb" -H "X-Api-Key: hunter2" n')).toMatch(/^curl -d "a .*\[hidden\] n$/);
        expect(redactSecrets('ls -lH && curl -H "X-Api-Key: hunter2" n')).not.toContain('hunter2');
        // a flag with a head longer than the reader reads: nothing it holds shows
        for (const header of [`"-HX-${'a'.repeat(300)}: hunter2"`, `-HX-${'a'.repeat(300)}:hunter2`, `-H${'""'.repeat(2000)}X:hunter2`]) {
            const text = `curl ${header} n`;
            expect(redactSecrets(text), text).not.toContain('hunter2');
            expect(redactSecrets(text), text).toContain(' n');
        }
        // continuations inside a long flag word are not each a word of their own
        const started = Date.now();
        for (const unit of ['-\\\n', '-""\\\n', '-s\\\n', "-H''\\\n"]) redactSecrets(unit.repeat(Math.ceil(100_000 / unit.length)));
        expect(Date.now() - started).toBeLessThan(2000);
    }, 60_000);

    it('a long word before a real header does not skip it, and a flag cluster too long to read counts as a flag (Opus M4, L16b on #2210)', () => {
        // a quote that ends in a flag-like word that is not -H: the closing quote is read as an opening one, and the read may reach the cap after a real -H began
        let leaks = 0;
        for (let filler = 140; filler <= 330; filler++) {
            for (const tail of ['-v', '--verbose', '-s', '-k']) {
                const text = `curl -d "a ${tail}" https://example.com/a${'x'.repeat(filler)} -H "X-Api-Key: hunter2" n`;
                if (redactSecrets(text).includes('hunter2')) leaks++;
            }
        }
        expect(leaks).toBe(0);
        // a cluster of 256+ flag letters hides the word it is in
        for (const n of [200, 254, 255, 256, 300, 2000]) {
            const text = `curl -s${'s'.repeat(n)}H 'X:"a hunter2"' n`;
            expect(redactSecrets(text), text).not.toContain('hunter2');
        }
        // a flag word of exactly the read length, or cut by the step cap, still takes the next word as its value (Opus L16b-edge, L16c)
        for (const text of [`curl -s${'s'.repeat(254)}H 'X:"a hunter2"' n`, `curl -s${'s'.repeat(253)}H "X: hunter2" n`, `curl -${'""'.repeat(1023)}H "X: hunter2" n`, `curl -${'""'.repeat(1022)}H "X: hunter2" n`, `curl --head${'""'.repeat(1023)}er "X: hunter2" n`, `curl --head${'""'.repeat(300)}er "X: hunter2" n`, `curl --h${'""'.repeat(1023)}eader "X: hunter2" n`]) {
            expect(redactSecrets(text), text.slice(0, 40)).not.toContain('hunter2');
        }
        // a cut read is still skipped in straight-line time
        const started = Date.now();
        redactSecrets(`curl -d "a -v" ${"-s\\''".repeat(40_000)}`);
        redactSecrets(`curl ${'"a -v" '.repeat(20_000)}`);
        expect(Date.now() - started).toBeLessThan(4000);
    }, 60_000);

    it('empty quotes in front of a matched header are read once, a flag-like word at the end of a quoted header value never lets a real header show, a host and port before a query with an `@` hide with the login (CodeRabbit on 141af5174, Opus M5, L17 on 9561e1062, vote of 9 Dec)', () => {
        // N pairs of empty quotes and continuations in front of a real header: one read, not one per pair
        const started = Date.now();
        for (const unit of ['""\\\n', "''\\\n", '$""', '""']) {
            const out = redactSecrets(`curl ${unit.repeat(Math.ceil(80_000 / unit.length))}-H "X: hunter2" done`);
            expect(out).not.toContain('hunter2');
            expect(out.endsWith(' done')).toBe(true);
        }
        expect(Date.now() - started).toBeLessThan(3000);
        // a header value that ends in a flag-like word hides what follows it (a quote that opens in a word hides to its end): safe, and the key never shows
        for (const text of ['curl -H "X: a -H" https://example.test done', "curl -H 'X: a -sH' https://example.test done"]) expect(redactSecrets(text), text).toMatch(/^curl .*\[hidden\]/);
        // a fake flag at the end of a quoted argument, then a real header whose value starts with a blank or holds a quote and a blank (Opus M5 on 9561e1062)
        for (const text of [
            'curl -d "use -H" -H " X-Api-Key: hunter2" n',
            `curl -d "pass -H" --header='X-Meta: 5" hunter2' n`,
            'curl -H -H "-H" "X-Api-Key: hunter2" n',
            "curl -H -H '-H' \"X-Api-Key: hunter2\" n",
            'curl -H -H "-H" X-Api-Key:hunter2 n',
            'curl -m "x -H "a -H " X-Api-Key: hunter2" n',
            "curl -m 'x -H 'a -H ' X-Api-Key: hunter2' n",
            'curl -m "x -H "a -H "\tX-Api-Key: hunter2" n',
            `curl -d "y -H "a -H 'X-Api-Key: abc" def-hunter2' n`,
        ]) {
            expect(redactSecrets(text), text).not.toContain('hunter2');
            expect(redactSecrets(text), text).not.toContain('def-hunter2');
        }
        // a host and a port in front of a query that holds an `@` are hidden with it, and every login with a `:` hides whole, a password that begins with digits and holds a raw `?` or `#` too
        // (a vote of GPT and the auditor, 9 Dec: when the end of a login cannot be told from a port, hide the whole span)
        for (const url of ['smtp://user.name:12345#abc@mail.example.com', 'mysql://db.admin:2024#Pass@db.example.com:3306/app', 'ftp://first.last:007#!xyz@host.test', 'postgres://alice%40corp.com:31337#k@host.test', 'git clone https://first.last:4096#@github.com/x.git', 'redis://default.user:99?x@host.test', 'postgres://app.user:1234?sslmode=require@host.test', '_https://example.test:8443?alice@example.test', 'https://10.0.0.5:8080?email=alice@example.test']) {
            const out = redactSecrets(url);
            expect(out, url).toContain(HIDDEN);
            expect(out, url).not.toMatch(/2024|abc|Pass|xyz|alice|31337|12345|1234|4096|007|99\?x|8443|8080/);
        }
        expect(redactSecrets('https://user:pw@example.test ok')).toBe(`https://${HIDDEN}@example.test ok`);
        expect(redactSecrets('https://john.smith:s3cret?x@host.test ok')).toBe(`https://${HIDDEN}@host.test ok`);
        expect(redactSecrets('https://admin:1234?x@host.test ok')).toBe(`https://${HIDDEN}@host.test ok`);
        // a harmless address with a port and no login stays readable (the control)
        for (const harmless of ['https://example.test:8443/health done', 'see https://example.test:8443 for the page', 'mail alice@example.test about it']) expect(redactSecrets(harmless), harmless).toBe(harmless);
        // the check of a dotted host is read once (a long run of dots is no slower)
        const long = Date.now();
        redactSecrets(`https://${'a.'.repeat(40_000)}b ok`);
        expect(Date.now() - long).toBeLessThan(1000);
    }, 60_000);

    it('a header cut off before its closing quote, or with a flag-like word in front, never leaves any part of its value (vote of GPT and the auditor, 9 Dec)', () => {
        // The secret is made up. Each text is cut at a different place; a hidden marker elsewhere in the output must not make a shown fragment pass.
        const secret = 'zq7hunterTWO';
        const fragments = ['zq7', 'hunter', 'TWO', 'terTW'];
        const heads = ['curl -H "X-Api-Key: ', "curl -H 'X-Api-Key: ", 'curl --header "X-Api-Key: ', 'curl -d "use -H" -H " X-Api-Key: ', 'curl -m "x -H "a -H " X-Api-Key: ', 'curl -H -H "-H" "X-Api-Key: ', 'curl -sSH "X-Api-Key: ', 'curl -H "X: a -H" https://example.test done ', 'curl -H "X-Ok: fine" -H "X-Api-Key: '];
        for (const head of heads) {
            // whole, and cut after every character of the secret, and with more text after it
            for (let cut = 1; cut <= secret.length; cut++) {
                for (const tail of ['', '" n', "' n", ' https://example.test done']) {
                    const text = `${head}${secret.slice(0, cut)}${tail}`;
                    const out = redactSecrets(text);
                    for (const fragment of fragments) if (secret.slice(0, cut).includes(fragment)) expect(out, text).not.toContain(fragment);
                    // (the secret's first character stands nowhere else in the text: a cut of one or two characters holds none of the fragments, and its value must be gone all the same)
                    expect(`${head}${tail}`).not.toContain(secret[0]);
                    expect(out, text).not.toContain(secret[0]);
                }
            }
        }
        // the control: a harmless command next to them reads as it was written
        for (const harmless of ['curl -H "Accept: text/plain" https://example.test/health', 'curl -s -o out.txt https://example.test/a done', 'ls -lH /tmp && echo done']) expect(redactSecrets(harmless), harmless).not.toContain('zq7');
        expect(redactSecrets('ls -la /tmp && echo done')).toBe('ls -la /tmp && echo done');
        expect(redactSecrets('echo "use -H for headers" and go on')).toContain('go on');
    });

    it('the header reader follows the shell: a flag before an operator takes nothing, a value may stand on the next line, a quote that opens inside a word hides to its end', () => {
        // `-H` and a command separator: the next word is another command's
        expect(redactSecrets('curl -H;echo K:v')).toBe('curl -H;echo K:v');
        // a flag that is the whole word takes the next word, after any blanks
        expect(redactSecrets("curl -H    'K: hunter2'  n")).toBe(`curl -H ${HIDDEN}  n`);
        // the header ends with its quote, what is glued to it goes too
        expect(redactSecrets("curl -H 'K: v'hunter2 n")).toBe(`curl -H ${HIDDEN} n`);
        // an unclosed quote hides the rest of the text (the text may be cut off)
        expect(redactSecrets('curl "-HX: hunter2 and more')).toBe(`curl -H ${HIDDEN}`);
    });

    it("a header value written as $'…', $\"…\" or with an escaped blank is hidden whole (Opus L7 on #2210)", () => {
        for (const text of ["curl -H $'K: hunter2' n", "curl --header=$'K: hunter2' n", "curl -H$'K: hunter2' n", "curl -H $'K: hun\\'ter2' n", 'curl -H $"K: hunter2" n', 'curl -H K:\\ hunter2 n']) {
            const out = redactSecrets(text);
            expect(out, text).not.toContain('hunter2');
            expect(out, text).not.toContain('ter2');
            expect(out.endsWith(' n'), text).toBe(true);
        }
    });

    it('a comment inside nested substitutions is paid for by its length: the time stays in step with the size of the text (Opus M1 on #2210)', () => {
        const level = (depth: number, length: number): string => (depth === 0 ? `$(#${'a'.repeat(length)}\n)` : `$(( "${level(depth - 1, length)}" ) x)`);
        const started = Date.now();
        const out = redactSecrets(`P=${level(14, 100_000)} PASSWORD=hunter2`);
        expect(Date.now() - started).toBeLessThan(2500);
        expect(out).not.toContain('hunter2');
    }, 60_000);

    it('runs of comments and many glued headers are read in straight-line time (Opus on #2210)', () => {
        const started = Date.now();
        for (const text of ['#\n'.repeat(100_000), '$( #\n'.repeat(40_000), "-H 'a'\"".repeat(30_000), "-H 'a'$'b\\'".repeat(20_000)]) redactSecrets(text);
        expect(Date.now() - started).toBeLessThan(3000);
    });

    it('an assignment glued to the closing quote of a header is part of the header and goes with it', () => {
        expect(redactSecrets("curl -H 'X: a=b'PASSWORD=hunter2 --url x")).toBe(`curl -H ${HIDDEN} --url x`);
        expect(redactSecrets("curl -H 'X: a=b'\\\nPASSWORD=hunter2 --url x")).toBe(`curl -H ${HIDDEN} --url x`);
        expect(redactSecrets('curl --header="A: b"tail=zzz ok')).toBe(`curl --header ${HIDDEN} ok`);
        expect(redactSecrets("curl -H 'A: b' -H 'C: d'e=f g")).toBe(`curl -H ${HIDDEN} -H ${HIDDEN} g`);
        // a word that ends at a shell mark is not glued to it
        expect(redactSecrets("curl -H 'A: b';echo hi")).toBe(`curl -H ${HIDDEN};echo hi`);
        expect(redactSecrets("curl -H 'A: b' | jq .")).toBe(`curl -H ${HIDDEN} | jq .`);
    });

    it('an assignment inside a quoted string is hidden to the closing quote, which stays', () => {
        expect(redactSecrets("-H 'X: a=b' 'P=secret' ok")).toBe(`-H ${HIDDEN} 'P=${HIDDEN}' ok`);
        expect(redactSecrets("-d 'pw=abc' -v")).toBe(`-d 'pw=${HIDDEN}' -v`);
        expect(redactSecrets('set -e; export "TOKEN=zzz two words" done')).toBe(`set -e; export "TOKEN=${HIDDEN}" done`);
        expect(redactSecrets('run "FOO=a \\" b" now')).toBe(`run "FOO=${HIDDEN}" now`);
    });

    it('words that only look like these stay, and a long text is read in time', () => {
        for (const text of ["it's a'b=c", 'say "hello" now', "echo 'plain words only'", "the 'a b' and 'c d'"]) {
            expect(redactSecrets(text)).toBe(text);
        }
        const started = Date.now();
        expect(redactSecrets(`${"-H 'a".repeat(8000)} end`).length).toBeGreaterThan(0);
        expect(redactSecrets(`${"'a=b ".repeat(8000)}`).length).toBeGreaterThan(0);
        expect(Date.now() - started).toBeLessThan(3000);
    });
});

describe('jwtRanges: a payload and signature left behind a cut key (Opus on #2244)', () => {
    it('hides the dotted payload and signature after a key, and leaves a whole token and plain dotted words alone', async () => {
        const { jwtRanges } = await import('../server/redactSecrets');
        const part = 'eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrstuvwxyz0123';
        const text = `sk-live-4f9a8b7c.${part} end`;
        const found = jwtRanges(text);
        expect(found).toEqual([[text.indexOf('eyJ'), text.indexOf(' end')]]);
        const whole = `x.eyJhbGciOiJIUzI1NiJ9.${part}`;
        expect(jwtRanges(whole)).toEqual([[whole.indexOf('eyJ'), whole.length]]);
        expect(jwtRanges('file.eyJ.txt and a.b.c.d')).toEqual([]);
    });
});

describe('redactSecrets: a flag that begins no header after many empty quotes is read once (CodeRabbit on #2210, 17 Dec)', () => {
    it('empty quotes joined by line continuations in front of `-H:` or a bare `-H` are read in linear time, and a real header after them is still hidden', () => {
        for (const flag of ['-H:', '-H', '-H;']) {
            for (const size of [20_000, 40_000]) {
                const text = `curl ${'""\\\n'.repeat(size)}${flag} done`;
                const started = Date.now();
                redactSecrets(text);
                expect(Date.now() - started, `${flag} x ${size}`).toBeLessThan(3000);
            }
        }
        const real = `curl ${'""\\\n'.repeat(2000)}-H "X-Api-Key: zq7hunterTWO" https://example.test done`;
        expect(redactSecrets(real)).not.toContain('zq7hunterTWO');
    }, 60_000);
});
