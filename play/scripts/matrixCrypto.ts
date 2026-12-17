import { fileURLToPath } from "node:url";
import { normalizePath, type Plugin } from "vite";

// matrix-js-sdk 32.4's source already awaits import("./rust-crypto"). Its published
// CommonJS client instead calls require("./rust-crypto") inside a Promise. Bundlers
// eagerly follow that edge, including the base64 WebAssembly in the guest download.
const matrix = (file: string) =>
    normalizePath(fileURLToPath(new URL(`../src/front/Chat/Connection/Matrix/${file}.ts`, import.meta.url)));
const facade = matrix("MatrixCrypto");
const downloader = matrix("downloadMatrixCrypto");
const isClient = (id = "") => normalizePath(id).endsWith("/matrix-js-sdk/lib/client.js");

export function matrixCrypto(): Plugin {
    let building = false;
    return {
        name: "matrix-crypto-on-demand",
        enforce: "pre",
        // Vite's development server prebundles CommonJS with esbuild.
        config(_config, { command }) {
            building = command === "build";
            return {
                optimizeDeps: {
                    esbuildOptions: {
                        plugins: [
                            {
                                name: "matrix-crypto-on-demand",
                                setup(build) {
                                    build.onResolve({ filter: /^\.\/rust-crypto$/ }, ({ importer }) =>
                                        isClient(importer) ? { path: facade } : undefined
                                    );
                                },
                            },
                        ],
                    },
                },
            };
        },
        resolveId(source, importer) {
            return source === "./rust-crypto" && isClient(importer) ? facade : undefined;
        },
        load(id) {
            if (building && id === downloader) {
                // A rejected import can stick in a browser's module map. Give retries a
                // new URL for this build's *same* hashed chunk. Use Rollup's own public
                // URL resolution so this works on subpaths and legacy SystemJS builds.
                const ref = this.emitFile({
                    type: "chunk",
                    name: "matrix-crypto",
                    id: matrix("MatrixCryptoRuntime"),
                    preserveSignature: "strict",
                });
                return `export function downloadMatrixCrypto(attempt) {
                    const url = new URL(import.meta.ROLLUP_FILE_URL_${ref});
                    if (attempt) url.searchParams.set("retry", String(attempt));
                    return import(/* @vite-ignore */ url.href);
                }`;
            }
            return undefined;
        },
        // Fail closed on SDK or bundler changes. This catches the guest download even
        // if the bytes are folded into a vendor chunk with an unrelated filename.
        generateBundle(_options, bundle) {
            const chunks = Object.values(bundle).filter((item) => item.type === "chunk");
            for (const chunk of chunks) {
                if (!chunk.moduleIds.some((id) => id.includes("/@matrix-org/matrix-sdk-crypto-wasm/"))) continue;
                if (chunk.name !== "matrix-crypto" || chunks.some((item) => item.imports.includes(chunk.fileName))) {
                    this.error("Matrix WebAssembly must only load through the signed-in chat import");
                }
            }
        },
    };
}
