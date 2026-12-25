/** The bytes behind a web address, or null when there are more than `most` of them. */
export async function readUpTo(url: string, most: number, signal: AbortSignal = AbortSignal.timeout(60_000)): Promise<Buffer | null> {
    if (!/^https?:\/\//i.test(url)) throw new Error('not a web address');
    const response = await fetch(url, { signal });
    if (!response.ok || !response.body) throw new Error(`the file could not be read (${response.status})`);
    if (Number(response.headers.get('content-length') ?? 0) > most) {
        await response.body.cancel();
        return null;
    }
    const pieces: Uint8Array[] = [];
    let size = 0;
    for await (const piece of response.body as unknown as AsyncIterable<Uint8Array>) {
        size += piece.length;
        if (size > most) return null;
        pieces.push(piece);
    }
    return Buffer.concat(pieces);
}
