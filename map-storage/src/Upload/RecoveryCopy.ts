// The names MapsManager gives the copies it keeps beside a room's file. A copy can be the only one of an edit: it is
// never served, and replacing a folder from a ZIP leaves it in place.
export const RECOVERY_COPY = /\.wam\.(replaced|unsaved)-[0-9a-f]{12,64}\.bak$/i;
