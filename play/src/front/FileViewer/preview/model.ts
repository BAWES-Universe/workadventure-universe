import {
    AmbientLight,
    Box3,
    DirectionalLight,
    DoubleSide,
    LoadingManager,
    Mesh,
    MeshStandardMaterial,
    PerspectiveCamera,
    Scene,
    Vector3,
    WebGLRenderer,
    Texture,
    type Object3D,
} from "three";
import { WIDTH, HEIGHT, imageOf } from "./canvas";

let renderer: WebGLRenderer | undefined;
async function object(ext: string, bytes: ArrayBuffer): Promise<Object3D> {
    if (ext === "stl") {
        const count = bytes.byteLength >= 84 ? new DataView(bytes).getUint32(80, true) : 0;
        if (
            !(count > 0 && 84 + 50 * count === bytes.byteLength) &&
            !/^\s*solid/i.test(new TextDecoder().decode(bytes.slice(0, 60)))
        )
            throw new Error("invalid");
        const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
        return new Mesh(new STLLoader().parse(bytes), new MeshStandardMaterial({ color: 0xbda97a, side: DoubleSide }));
    }
    if (ext === "obj") {
        const source = new TextDecoder("utf8", { fatal: true }).decode(bytes);
        if (!/^\s*v\s+/m.test(source) || !/^\s*f\s+/m.test(source)) throw new Error("invalid");
        const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
        const group = new OBJLoader().parse(source);
        group.traverse((part) => {
            if (part instanceof Mesh) {
                for (const material of [part.material].flat()) {
                    material.side = DoubleSide;
                    if (!material.vertexColors) material.color.setHex(0x69a397);
                }
            }
        });
        return group;
    }
    if (new DataView(bytes).getUint32(0, true) !== 0x46546c67) throw new Error("invalid");
    const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
    // A GLB here must be self-contained. Only blob URLs created for embedded images by the reader are permitted.
    const jsonSize = new DataView(bytes).getUint32(12, true);
    const model = JSON.parse(new TextDecoder().decode(bytes.slice(20, 20 + jsonSize))) as {
        images?: { uri?: unknown }[];
        buffers?: { uri?: unknown }[];
    };
    if ([...(model.images ?? []), ...(model.buffers ?? [])].some((part) => part.uri !== undefined))
        throw new Error("external");
    const manager = new LoadingManager().setURLModifier((url) => {
        if (!url.startsWith("blob:")) throw new Error("external");
        return url;
    });
    return (await new GLTFLoader(manager).parseAsync(bytes, "")).scene;
}

export async function modelImage(ext: string, bytes: ArrayBuffer) {
    const model = await object(ext, bytes);
    try {
        renderer ??= new WebGLRenderer({ antialias: true });
        renderer.setSize(WIDTH, HEIGHT, false);
        renderer.setClearColor(0xe9e5ef);
        const scene = new Scene();
        const box = new Box3().setFromObject(model);
        const radius = box.getSize(new Vector3()).length() / 2;
        if (!Number.isFinite(radius) || radius <= 0) throw new Error("size");
        model.position.sub(box.getCenter(new Vector3()));
        const camera = new PerspectiveCamera(38, WIDTH / HEIGHT, radius / 100, radius * 20);
        camera.position.set(1.2, 0.9, 1.6).setLength(radius * 3.2);
        camera.lookAt(0, 0, 0);
        const light = new DirectionalLight(0xffffff, 2.3);
        light.position.set(-2, 5, 6);
        scene.add(model, new AmbientLight(0xffffff, 0.95), light);
        renderer.render(scene, camera);
        return imageOf(renderer.domElement);
    } finally {
        model.traverse((node) => {
            if (!(node instanceof Mesh)) return;
            node.geometry.dispose();
            for (const material of [node.material].flat()) {
                for (const value of Object.values(material)) if (value instanceof Texture) value.dispose();
                material.dispose();
            }
        });
        renderer?.renderLists.dispose();
    }
}
