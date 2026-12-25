// Run in a child process so a real SIGTERM never reaches the test runner.
import { mapsManager } from "../MapsManager";
import { registerShutdown } from "../Shutdown";

async function placeChair(key: string) {
    const map = await mapsManager.getOrLoadGameMap(key);
    await mapsManager.executeCommand(key, "localhost", {
        commandId: "place-chair",
        execute: () => {
            const wam = map.getWam();
            if (!wam) throw new Error("Missing WAM");
            wam.entities.chair = { x: 10, y: 20, prefabRef: { collectionName: "Furniture", id: "chair" } };
            return Promise.resolve(key === "second.wam" ? wam : undefined);
        },
    });
}

// Simulate a second room finishing its first edit while the servers drain in-flight requests.
registerShutdown(() => placeChair("second.wam"));
placeChair("first.wam")
    .then(() => process.kill(process.pid, "SIGTERM"))
    .catch((error) => {
        console.error(error);
        process.exit(1);
    });
