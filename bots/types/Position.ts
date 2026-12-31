/**
 * The bots' own copy of the two map shapes they share with the web app.
 * Importing them from play/src made the bots type check follow the import into the whole web app.
 */
export interface PositionInterface {
    x: number;
    y: number;
}

export interface ViewportInterface {
    left: number;
    top: number;
    right: number;
    bottom: number;
}
