/**
 * The readers by kind. Every one is a pure function of a file's bytes: no fetching, no writing, no following a link, no secrets in
 * reach. This is the only thing the parser process runs (and what tests run in place of it).
 */
import { readArchive } from './ArchiveReader';
import { readEmail } from './EmailReader';
import { readPdf } from './PdfReader';
import { readPresentation } from './PresentationReader';
import { runSheetCheck } from './SpreadsheetChecks';
import { runSheetOp } from './SpreadsheetOps';
import { readSpreadsheet } from './SpreadsheetReader';
import { readWord } from './WordReader';
import { ReadRefusal, type ReadJob, type ReadOutput } from './types';

export async function readDocument(job: ReadJob, bytes: Uint8Array): Promise<ReadOutput> {
    switch (job.kind) {
        case 'word':
            return readWord(bytes, job);
        case 'spreadsheet':
            if (job.check) return runSheetCheck(bytes, job);
            return job.op ? runSheetOp(bytes, job) : readSpreadsheet(bytes, job);
        case 'presentation':
            return readPresentation(bytes, job);
        case 'archive':
            return readArchive(bytes, job);
        case 'pdf':
            return readPdf(bytes, job);
        case 'email':
            return readEmail(bytes, job);
        default:
            throw new ReadRefusal('unsupported', 'this kind of file is not read here');
    }
}
