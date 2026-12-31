/**
 * A PDF read into its text (pdf-parse), moved here unchanged from FileParser so it runs in the parser process with the other readers.
 */
import { ReadRefusal, type ReadJob, type ReadOutput } from './types';

export async function readPdf(bytes: Uint8Array, job: ReadJob): Promise<ReadOutput> {
    const maxChars = job.maxChars;
    // The time for this file counts from here, so the first load of the PDF library is part of it
    const startedAt = Date.now();
    try {
        // Dynamic import: pdf-parse v2 uses the class-based API (PDFParse)
        const { PDFParse } = await import('pdf-parse');
        // The load took the time that was left: refuse before any extraction starts
        const left = job.timeLimitMs - (Date.now() - startedAt);
        if (left <= 0) throw new ReadRefusal('timeout', 'it took too long to read');
        const parser = new PDFParse({ data: new Uint8Array(bytes) });
        let pageCount = 0;
        let timedOut = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            // The time left for this file ends the extraction, so a slow PDF inside an archive cannot take the text already read from
            // the files before it (the process limit stays as the backstop)
            const budget = new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    timedOut = true;
                    reject(new ReadRefusal('timeout', 'it took too long to read'));
                }, Math.max(1, left));
            });
            const extract = async () => {
                const info = await parser.getInfo();
                // destroy() does nothing while the document is still loading: a load that finishes after the time is up must not go on to read the text
                if (timedOut || Date.now() - startedAt > job.timeLimitMs) throw new ReadRefusal('timeout', 'it took too long to read');
                pageCount = info.total || 0;
                return parser.getText();
            };
            const textResult = await Promise.race([extract(), budget]);
            const text = textResult.text?.trim() || '';
            if (!text) {
                return {
                    type: 'document',
                    text: '[PDF document — no extractable text content]',
                    summary: `PDF (${pageCount} pages, no extractable text)`,
                    metadata: { pageCount },
                    noText: true,
                };
            }
            const truncated = text.length > maxChars;
            return {
                type: 'document',
                text: truncated ? text.slice(0, maxChars) : text,
                summary: `PDF document (${pageCount} pages, ${text.length} chars${truncated ? ', truncated' : ''})`,
                truncated,
                totalChars: text.length,
                metadata: { pageCount },
            };
        } finally {
            if (timer) clearTimeout(timer);
            // After a timeout the extraction may still be running: it is let go of, not waited for
            if (timedOut) void parser.destroy().catch(() => undefined);
            else await parser.destroy();
        }
    } catch (error: any) {
        if (error instanceof ReadRefusal) throw error;
        if (error?.name === 'PasswordException') throw new ReadRefusal('unsupported', 'This PDF is locked with a password. Say so, and ask for a copy without one');
        return {
            type: 'document',
            text: `[Failed to extract PDF content: ${error.message || 'Unknown error'}]`,
            summary: 'Failed to parse PDF',
            metadata: { pageCount: undefined },
            outcome: 'invalid',
        };
    }
}
