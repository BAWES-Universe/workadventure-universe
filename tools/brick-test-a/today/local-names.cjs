// Test plumbing, loaded into the test copy of the bot server with NODE_OPTIONS=--require; its own code is untouched. The bot server checks a
// name with DNS before it reads a file: DNS knows the real Universe, and here it is told about the local copy's file store and test websites.
const dns = require('node:dns');
const ADDRESS = process.env.LOCAL_PUBLIC_ADDRESS;
const OURS = new Set(['universe.testa.example', 'hillside.example']);
const none = (name) => Object.assign(new Error(`queryAaaa ENODATA ${name}`), { code: 'ENODATA' });
const { resolve4, resolve6 } = dns.promises;
dns.promises.resolve4 = async (name, ...rest) => (OURS.has(name) ? [ADDRESS] : resolve4.call(dns.promises, name, ...rest));
dns.promises.resolve6 = async (name, ...rest) => { if (OURS.has(name)) throw none(name); return resolve6.call(dns.promises, name, ...rest); };
require('node:module').syncBuiltinESMExports();
