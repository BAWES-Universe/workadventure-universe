import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
// Resolve to the real repo artifacts: play/public/manifest.webmanifest + play/public/static/universe-icon-*.png
// PUBLIC_DIR lets the isolated test runner point at the real repo's play/public without the monorepo graph.
const publicDir = process.env.PUBLIC_DIR
  ? resolve(process.env.PUBLIC_DIR)
  : resolve(__dirname, "../../../public");
const manifestPath = resolve(publicDir, "manifest.webmanifest");

function pngSize(path: string): { w: number; h: number } {
  const buf = readFileSync(path);
  // PNG IHDR width/height are big-endian uint32 at byte offsets 16 and 20.
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

describe("Universe PWA manifest (#3)", () => {
  it("ships play/public/manifest.webmanifest with Universe identity", () => {
    expect(existsSync(manifestPath)).toBe(true);
    const m = JSON.parse(readFileSync(manifestPath, "utf8"));
    expect(m.name).toBe("BAWES Universe");
    expect(m.short_name).toBe("Universe");
    expect(m.display).toBe("fullscreen");
    expect(m.orientation).toBe("landscape");
    expect(m.theme_color).toBe("#000000");
  });

  it("references branded 192 + maskable 512 icons that exist on disk at the right size", () => {
    const m = JSON.parse(readFileSync(manifestPath, "utf8"));
    const icons = m.icons as Array<{ src: string; sizes: string; purpose?: string }>;
    const i192 = icons.find((i) => i.sizes === "192x192");
    const i512 = icons.find((i) => i.sizes === "512x512");
    expect(i192).toBeTruthy();
    expect(i512).toBeTruthy();
    expect(i512!.purpose).toContain("maskable");

    const p192 = resolve(publicDir, "static/universe-icon-192.png");
    const p512 = resolve(publicDir, "static/universe-icon-512.png");
    expect(existsSync(p192)).toBe(true);
    expect(existsSync(p512)).toBe(true);
    expect(pngSize(p192)).toEqual({ w: 192, h: 192 });
    expect(pngSize(p512)).toEqual({ w: 512, h: 512 });
  });
});