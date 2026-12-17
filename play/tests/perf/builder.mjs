import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
export async function buildGame(play, out, release = false) {
    const vite = createRequire(resolve(play, "package.json")).resolve("vite/package.json");
    process.chdir(play);
    const { build } = await import(pathToFileURL(resolve(dirname(vite), "dist/node/index.js")));
    let changed = false;
    const report = {
        name: "game-load-report",
        transform(code, id) {
            if (release && id.endsWith("/src/svelte.ts")) {
                changed = true;
                return { code: code + '\nperformance.mark("fixture-release");', map: null };
            }
        },
        generateBundle(_, bundle) {
            const chunks = Object.values(bundle)
                .filter((x) => x.type === "chunk")
                .map((c) => ({
                    name: c.fileName,
                    entry: c.isEntry,
                    imports: c.imports,
                    dynamic: c.dynamicImports,
                    modules: Object.entries(c.modules)
                        .map(([id, m]) => [
                            id
                                .replaceAll("\\", "/")
                                .split("/node_modules/")
                                .pop()
                                .split("/src/front/")
                                .pop()
                                .replaceAll(dirname(play), ""),
                            m.renderedLength,
                        ])
                        .sort((a, b) => b[1] - a[1]),
                }));
            mkdirSync(out, { recursive: true });
            writeFileSync(out + "/bundle.json", JSON.stringify(chunks));
        },
    };
    await build({ plugins: [report], build: { outDir: out, emptyOutDir: true } });
    if (release && !changed) throw Error("Could not change fixture application entry");
}
if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await buildGame(resolve(process.argv[2]), resolve(process.argv[3]), process.argv[4] === "release");
}
