/** The store refused a conditional write: the file is no longer the one we read. */
export function isWriteConflict(error: unknown): boolean {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    return status === 404 || status === 409 || status === 412;
}

/** Refused at the first send. A client that sends again can be told of a conflict about its own write, which did land. */
export function isRefusedOutright(error: unknown): boolean {
    return isWriteConflict(error) && ((error as { $metadata?: { attempts?: number } }).$metadata?.attempts ?? 1) <= 1;
}
