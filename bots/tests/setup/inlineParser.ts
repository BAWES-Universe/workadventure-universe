/**
 * Tests read files in the test's own process (the pool's inline executor) so a test can mock a library such as mammoth. The bot
 * server never does: it reads every file in a parser process of its own (services/filereading/ParserPool). The process path has
 * its own tests (tests/ParserPool.test.ts, tests/filereading/*.test.ts).
 */
import { readDocument } from '../../services/filereading/DocumentReaders';
import { inlineExecutor, ParserPool } from '../../services/filereading/ParserPool';

ParserPool.useForTests(new ParserPool({ ...ParserPool.configFromEnvironment(), executor: inlineExecutor(readDocument) }));
