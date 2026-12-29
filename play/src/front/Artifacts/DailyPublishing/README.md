# Daily publishing in the Game

The existing artifact list keeps its own paging, header and scroll container. The shared OpenHereRow action loads the extension for that list, and doneToday.ts for a single artifact. The window components themselves are held by other changes. When those changes land, prefer mounting DailyPublishing directly before the old rows, with the component's visible prop set by the parent. Keep the three tabs inside that same window.

## Connecting the remaining work

-   Orbit records publishing days; no browser route writes one. The Game reads them with the person's IANA time zone.
-   For a link publish, doneToday.ts watches the publish receipt on the artifact window. It adds "Done today" only when an unearned day became earned on the same local date for the project on screen.
-   For a Library or Discover success, call showSharingResult from window.ts while the window is active. Supply the destination, an open callback for that specific card and the team name or listing state. Pass the credited local date only for a newly earned personal day. Keep an unsuccessful listing out of the gallery.
-   Gallery owners provide the discover and library slots and openTeamCopy(teamId, copyId, version). The activity view shows the team copy's title until a reader exists. Recheck access at open and never substitute a personal URL.
-   ProfilePinsPage is the public reader, also used for the owner's preview. Mount it in the visit card with the Orbit user ID once that file is available. Only the exact still-public version can be pinned. Do not expose a private historical version to enable comparisons.
-   The feature uses its own dailyPublishing.ts locale index while the general locale indexes are held by other work.

## Rollback

Revert the Game commit independently. It adds five authenticated read or personal-edit handlers and the presentation layer. It does not change existing publish, restore or sharing writes, or remove stored history.
