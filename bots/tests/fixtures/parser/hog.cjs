// Takes memory until something stops it: the heap, then buffers outside it.
const keep = [];
process.stdin.resume();
setInterval(() => { keep.push(Buffer.alloc(64 * 1024 * 1024, 1)); }, 5);
