import type { Log } from "@sentry/node";
import { withoutCredentials } from "../../libs/shared-utils/src/Sentry/withoutCredentials";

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
    return withoutCredentials(copy);
}
