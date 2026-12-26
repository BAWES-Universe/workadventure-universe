/** The store refused a conditional write: the file is no longer the one we read. */
export function isWriteConflict(error: unknown): boolean {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    return status === 404 || status === 409 || status === 412;
}
