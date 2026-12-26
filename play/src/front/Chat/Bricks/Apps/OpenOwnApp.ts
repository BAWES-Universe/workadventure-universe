import { get } from "svelte/store";
import { loadMyApps, myAppsStore } from "./AppsStore";
import { openAppsPage } from "./OpenApps";

const sameName = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * A Brick needs an app of the person's own, by this name. One they already added under it is looked for in Apps, to give
 * to the Brick; otherwise "Add your own app" opens with the name filled in.
 */
export async function openOwnApp(name: string): Promise<void> {
    await loadMyApps();
    const has = get(myAppsStore)?.some((app) => sameName(app.name) === sameName(name));
    openAppsPage(has ? { search: name } : { addOwn: name });
}
