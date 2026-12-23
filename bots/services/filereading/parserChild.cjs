'use strict';
// The parser process starts here, in plain JavaScript, so it needs no ts-node or tsx: the TypeScript of the readers is turned
// into JavaScript as it is loaded, with the compiler the bot server already has.
// The PDF library's canvas brings an allocator (mimalloc) that otherwise takes 1 GiB of this process's memory limit the moment it
// loads, leaving so little that an ordinary allocation can end a PDF's read, and every file of a ZIP with it. Set before it loads.
process.env.MIMALLOC_ARENA_EAGER_COMMIT = '0';
const fs = require('fs');
const ts = require('typescript');

require.extensions['.ts'] = function load(module, filename) {
    const source = fs.readFileSync(filename, 'utf8');
    const out = ts.transpileModule(source, {
        fileName: filename,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true, resolveJsonModule: true },
    });
    module._compile(out.outputText, filename);
};

require('./parserChild.ts');
