process.stdin.resume();
setTimeout(() => { process.stdout.write('not json at all\n', () => process.exit(0)); }, 20);
