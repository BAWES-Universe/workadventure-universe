/**
 * A PDF read into its text (pdf-parse), moved here unchanged from FileParser so it runs in the parser process with the other readers.
 */
import { ReadRefusal, type ReadJob, type ReadOutput } from './types';

export async function readPdf(bytes: Uint8Array, job: ReadJob): Promise<ReadOutput> {
    const maxChars = job.maxChars;
    try {
        // Dynamic import: pdf-parse v2 uses the class-based API (PDFParse)
        const { PDFParse } = await import('pdf-parse');
        const parser = new PDFParse({ data: new Uint8Array(bytes) });
        let pageCount = 0;
        try {
            const info = await parser.getInfo();
            pageCount = info.total || 0;
            const textResult = await parser.getText();
            const text = textResult.text?.trim() || '';
            if (!text) {
                return {
                    type: 'document',
                    text: '[PDF document — no extractable text content]',
                    summary: `PDF (${pageCount} pages, no extractable text)`,
                    metadata: { pageCount },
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
            await parser.destroy();
        }
    } catch (error: any) {
        if (error instanceof ReadRefusal) throw error;
        return {
            type: 'document',
            text: `[Failed to extract PDF content: ${error.message || 'Unknown error'}]`,
            summary: 'Failed to parse PDF',
            metadata: { pageCount: undefined },
            outcome: 'invalid',
        };
    }
}
