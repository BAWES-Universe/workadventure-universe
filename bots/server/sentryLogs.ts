import type { Log } from "@sentry/node";
import { withoutCredentials } from "../../libs/shared-utils/src/Sentry/withoutCredentials";
import { withoutEmailsDeep } from "./redactEmails";

/**
 * For `beforeSendLog`. A log's values are the very objects the code handed to console, so a copy is cleaned: cleaning
 * them where they are would change what the server is still using.
 */
export function logWithoutCredentials(log: Log): Log | null {
    let copy: Log;
    try {
        copy = JSON.parse(JSON.stringify(log)) as Log;
    } catch {
        // Something in it cannot be copied (it holds itself): send the line without its values rather than unread
        copy = { level: log.level, message: String(log.message) };
    }
    return withoutEmailsDeep(withoutCredentials(copy));
}

/** For `beforeSend` and `beforeSendTransaction`: no credential, and no email address in anything the report says. */
export function reportWithoutCredentials<E extends object>(event: E): E {
    const clean = withoutCredentials(event) as E & { sdkProcessingMetadata?: unknown };
    const { sdkProcessingMetadata, ...rest } = clean;
    return { ...withoutEmailsDeep(rest), sdkProcessingMetadata } as unknown as E;
}
