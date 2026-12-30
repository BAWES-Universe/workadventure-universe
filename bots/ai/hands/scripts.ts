import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const source = (name: string) => readFileSync(join(__dirname, 'computer', name), 'utf8');

/** The programs a Brick's computer is given once: one measures a song, one opens a page as the person would. */
export const COMPUTER_SCRIPTS = { measureSong: source('measure-song.mjs'), openPage: source('open-page.mjs') };
