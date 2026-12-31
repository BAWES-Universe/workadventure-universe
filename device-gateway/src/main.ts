// Process entry point of the device gateway. Run with `npm start`.
import { optionsFromEnv, startupProblem, startupWarning } from "./config.ts";
import { DeviceGateway } from "./server.ts";

const options = optionsFromEnv();
const problem = startupProblem(options);
if (problem) {
    console.error(`[device-gateway] ${problem}`);
    process.exit(1);
}
const warning = startupWarning(options);
if (warning) console.warn(`[device-gateway] ${warning}`);
const gateway = new DeviceGateway(options);
const port = await gateway.listen();
console.log(`[device-gateway] listening on ${options.host}:${port}`);

let stopping = false;
const stop = async () => {
    if (stopping) return;
    stopping = true;
    await gateway.close();
    process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
