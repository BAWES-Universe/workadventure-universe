import type { Breadcrumb, BreadcrumbHint } from "@sentry/node";
import { SAFE_FETCH_CLIENT_NAME } from "../services/SafeFetch";

/**
 * Sentry keeps the last console lines as breadcrumbs and attaches them to every error. A console line can hold what
 * somebody said or what a tool answered, so none are kept (#1841): errors still carry their stack, and warnings and
 * errors still reach Sentry as logs, whose lines are written without words.
 *
 * The pages and pictures a Brick fetches for a reply card (SafeFetch) are the same: their address is whatever shop a
 * person was shown, so no breadcrumb is kept for those requests either. Other requests keep theirs.
 */
export function withoutConsoleBreadcrumbs(breadcrumb: Breadcrumb, hint?: BreadcrumbHint): Breadcrumb | null {
    if (breadcrumb.category === "console") return null;
    const request = (hint as { request?: { getHeader?: (name: string) => unknown } } | undefined)?.request;
    if (request?.getHeader?.("user-agent") === SAFE_FETCH_CLIENT_NAME) return null;
    return breadcrumb;
}
