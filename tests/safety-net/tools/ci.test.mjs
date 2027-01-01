import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const suite = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const git = (...args) => execFileSync("git", args, { cwd: suite, encoding: "utf8" }).trim();
const head = git("rev-parse", "HEAD");

// Exercise the real selector, report and job scripts without GitHub, a game server or a browser.
function fixture(t) {
    const root = mkdtempSync(join(tmpdir(), "safety-net-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const dir = join(root, "tests/safety-net");
    const bin = join(dir, "node_modules/.bin");
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(dir, "stack"));
    mkdirSync(join(dir, "results"));
    for (const path of ["tools", "checklist.json"]) symlinkSync(join(suite, path), join(dir, path));
    copyFileSync(join(suite, "report.mjs"), join(dir, "report.mjs"));
    const summary = join(root, "summary");
    const output = join(root, "output");
    for (const file of [summary, output]) writeFileSync(file, "");
    const run = (tool, env) =>
        spawnSync("bash", [join(suite, "tools", tool)], {
            cwd: suite,
            encoding: "utf8",
            env: {
                PATH: bin + ":" + process.env.PATH,
                GIT_DIR: git("rev-parse", "--absolute-git-dir"),
                GAME_DIR: root,
                GITHUB_STEP_SUMMARY: summary,
                GITHUB_OUTPUT: output,
                GITHUB_REPOSITORY: "fixture/game",
                ...env,
            },
        });
    writeFileSync(
        join(bin, "gh"),
        `#!/usr/bin/env bash
set -eu
case "$2" in
    */workflows/player-safety-net.yml/runs?event=schedule*) echo "$RUNS" ;;
    */runs/13/jobs) echo '{"jobs":[]}' ;;
    */runs/12/jobs) echo "$JOBS" ;;
    *) exit 1 ;;
esac | jq -r "$4"`,
        { mode: 0o755 }
    );
    writeFileSync(join(dir, "stack/stack.sh"), 'echo "$1" >> "$GAME_DIR/lifecycle"');
    writeFileSync(
        join(bin, "playwright"),
        `#!/usr/bin/env bash
echo "$@" > "$GAME_DIR/command"
echo "$RESULT" > results/results.json
exit "$CODE"`,
        { mode: 0o755 }
    );
    return { run, read: (file) => readFileSync(join(root, file), "utf8") };
}

for (const [previous, same] of [
    [undefined, false],
    ["a different commit", false],
    [head, true],
]) {
    test(`daily checks after ${previous ?? "no previous run"}`, (t) => {
        const { run, read } = fixture(t);
        const result = run("daily.sh", {
            RUNS: JSON.stringify({ workflow_runs: previous ? [{ id: 13 }, { id: 12 }] : [] }),
            JOBS: JSON.stringify({ jobs: [{ steps: [{ name: "Daily target " + previous, conclusion: "success" }] }] }),
        });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(read("output"), same ? "unchanged=true\n" : "");
    });
}

for (const event of ["push", "schedule"]) {
    test(event + " selects the right tests, reports both viewports and preserves failures", (t) => {
        const { run, read } = fixture(t);
        const tests = ["phone", "desktop"].map((projectName) => ({
            projectName,
            status: projectName === "phone" ? "expected" : "unexpected",
            results: [{}],
        }));
        const spec = { title: "CH-107 Test question", file: "fixture", tests };
        const result = run("run-ci.sh", {
            GITHUB_EVENT_NAME: event,
            BEFORE: "0".repeat(40),
            RESULT: JSON.stringify({ suites: [{ specs: [spec] }] }),
            CODE: "1",
        });
        assert.equal(result.status, 1, result.stderr);
        assert.equal(read("lifecycle"), "setup\nstart\nwait\nstop\n");
        assert.equal(read("summary"), `**1 of 2 checks pass** on ${head} (phone 1/1, desktop 0/1).\n`);
        if (event === "schedule") {
            assert.equal(read("command"), "test\n");
        } else {
            assert.match(read("command"), /^test --grep /);
            for (const id of ["CH-107", "OR-112", "OR-113", "OR-114"]) assert.ok(read("command").includes(id));
        }
    });
}

test("a green run publishes one passing summary line", (t) => {
    const { run, read } = fixture(t);
    const tests = ["phone", "desktop"].map((projectName) => ({ projectName, status: "expected", results: [{}] }));
    const spec = { title: "OR-114 Drive", file: "fixture", tests };
    const result = run("run-ci.sh", {
        GITHUB_EVENT_NAME: "push",
        BEFORE: head,
        RESULT: JSON.stringify({ suites: [{ specs: [spec] }] }),
        CODE: "0",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(read("summary"), `**2 of 2 checks pass** on ${head} (phone 1/1, desktop 1/1).\n`);
});
