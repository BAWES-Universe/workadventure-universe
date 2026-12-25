import { SimpleCoWebsite } from "./SimpleCoWebsite";

/** The Drive (approved items 28 and 36): every file the person's Bricks keep, as an item of the window. */
export class DriveCoWebsite extends SimpleCoWebsite {
    constructor() {
        // Read from Orbit; there is no page to load.
        super(new URL("about:blank"), false, undefined, undefined, true, true);
    }
}
