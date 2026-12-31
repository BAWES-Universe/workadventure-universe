import { ENTITIES_FOLDER_PATH, ENTITY_COLLECTION_FILE } from "@workadventure/map-editor";

/** Where the objects people uploaded for a room's world are listed, from the address of the room's file. */
export function customEntityCollectionUrl(wamFileUrl: string, mapStorageUrl: string): string {
    const wamUrl = new URL(wamFileUrl);
    // Extract universe/world from WAM path - REQUIRED
    const pathParts = wamUrl.pathname.split("/").filter((p) => p);

    if (pathParts.length < 3) {
        throw new Error(`Invalid WAM path format: expected at least 3 path segments, got: ${wamUrl.pathname}`);
    }

    // If first part looks like a domain, skip it
    const startIndex = pathParts[0].includes(".") ? 1 : 0;

    if (pathParts.length < startIndex + 3) {
        throw new Error(`Invalid WAM path format: expected universe/world/room structure, got: ${wamUrl.pathname}`);
    }

    const universeWorldPath = `${pathParts[startIndex]}/${pathParts[startIndex + 1]}`;

    // Construct URL with universe/world scope
    // Use room.mapStorageUrl which correctly handles path prefixes for reverse proxy setups
    // ENTITIES_FOLDER_PATH starts with "/": no "//" here, or the proxy merges it and asks map-storage for another
    // file than the one it saved (#1636).
    return new URL(`${universeWorldPath}${ENTITIES_FOLDER_PATH}/${ENTITY_COLLECTION_FILE}`, mapStorageUrl).toString();
}
