// Unit checks for the WebXR stabiliser (src/viewers/webxr-stabiliser.ts) against a mock of model-viewer 4.4.0's
// ARRenderer: placement, anchors (including never deleting an anchor after its session ended, which crashes
// Chrome on Android), and render-size capping. Run after building: npm run build-ts && npm test
const path = require("path");
let clock = 0;
Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => clock } });
class FakeHTMLElement {}
globalThis.HTMLElement = FakeHTMLElement;
globalThis.window = { devicePixelRatio: 3.5, screen: { width: 412, height: 915 }, XRRigidTransform: class { constructor(p, o) { this.position = p; this.orientation = o; } } };
let lastInit = null;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { xr: { requestSession(mode, init) { lastInit = init; return Promise.resolve({}); } } } });
const S = require(process.argv[2] || path.join(__dirname, "..", "dist", "viewers", "webxr-stabiliser.js"));
const assert = (c, m) => { if (!c) { console.log("FAIL: " + m); process.exitCode = 1; } else console.log("ok   " + m); };

const v3 = (x = 0, y = 0, z = 0) => ({ x, y, z, copy(o) { this.x = o.x; this.y = o.y; this.z = o.z; return this; }, set(a, b, c) { this.x = a; this.y = b; this.z = c; return this; } });
const quat = () => ({ x: 0, y: 0, z: 0, w: 1, setFromAxisAngle(a, ang) { const s = Math.sin(ang / 2); this.x = a.x * s; this.y = a.y * s; this.z = a.z * s; this.w = Math.cos(ang / 2); return this; } });
const yawOf = (q) => Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.x * q.x + q.y * q.y));

// --- mock model-viewer renderer + ARRenderer
let fbScale = 1;
const listeners = [];
const ar = {
    presentedScene: null, currentSession: null, xrMode: "screen-space", placementComplete: false, placementBox: { show: true },
    isTranslating: false, isRotating: false, isTwoHandInteraction: false, wasTwoFingering: false,
    goalPosition: v3(), goalYaw: 0,
    threeRenderer: { xr: { isPresenting: false, getReferenceSpace: () => "local", setFramebufferScaleFactor: (s) => { fbScale = s; } } },
    addEventListener(t, f) { listeners.push(f); }, dispatchEvent(e) { listeners.forEach((f) => f(e)); },
    floorFound: false,
    onWebXRFrame(time, frame) { // stock behaviour, simplified: floor hit sets goal y, damped movement toward the goal
        const scene = this.presentedScene; const p = scene.scenePivot.position;
        if (this.floorFound && !this.placed) { this.placed = true; this.goalPosition.y = -1.4; this.dispatchEvent({ type: "status", status: "object-placed" }); }
        for (const k of ["x", "y", "z"]) { const d = this.goalPosition[k] - p[k]; p[k] = Math.abs(d) < 1e-5 ? this.goalPosition[k] : p[k] + d * 0.5; }
        const cy = yawOf(scene.scenePivot.quaternion), dy = this.goalYaw - cy;
        scene.scenePivot.quaternion.setFromAxisAngle({ x: 0, y: 1, z: 0 }, Math.abs(dy) < 1e-6 ? this.goalYaw : cy + dy * 0.5);
        this.rendered = { visible: scene.scenePivot.visible, x: p.x, y: p.y, z: p.z, yaw: yawOf(scene.scenePivot.quaternion) };
    }
};
const renderer = { arRenderer: ar };
const rendererSym = Symbol("renderer");
class Base extends FakeHTMLElement { get [rendererSym]() { return renderer; } }
class ModelViewer extends Base {}

(async () => {
    S.requestWebXRAnchors();
    const init = { requiredFeatures: [], optionalFeatures: ["hit-test", "dom-overlay"] };
    navigator.xr.requestSession("immersive-ar", init);
    assert(lastInit.optionalFeatures.join() === "hit-test,dom-overlay,anchors" && init.optionalFeatures.length === 2, "anchors requested as optional feature, caller's options untouched");
    S.requestWebXRAnchors(); navigator.xr.requestSession("immersive-ar", {});
    assert(lastInit.optionalFeatures.join() === "anchors", "wrapper installed once");

    const stab = S.installWebXRStabiliser(new ModelViewer());
    assert(stab && S.installWebXRStabiliser(new ModelViewer()) === stab, "finds renderer via Symbol(renderer), installs once");
    assert(Math.abs(fbScale - Math.sqrt(2400000 / (412 * 3.5 * 915 * 3.5))) < 1e-9 && fbScale < 1, "high-res screen renders AR at scale " + fbScale.toFixed(2));

    // --- session 1
    const attrs = new Set();
    const scene = { element: { setAttribute: (a) => attrs.add(a), removeAttribute: (a) => attrs.delete(a) }, shadow: 0.01, setShadowIntensity(v) { this.shadow = v; } };
    scene.scenePivot = { position: v3(0, 0, -2.2), quaternion: quat(), visible: true, parent: scene };
    ar.goalPosition.set(0, 0, -2.2); ar.goalYaw = 0.3; scene.scenePivot.quaternion.setFromAxisAngle({ x: 0, y: 1, z: 0 }, 0.3);
    const anchors = []; let drift = { x: 0, y: 0, z: 0, yaw: 0 }; let anchorFail = false;
    const makeSession = (renderState) => { const l = []; return { renderState, ended: false, addEventListener(t, f) { if (t === "end") l.push(f); }, end() { this.ended = true; l.forEach((f) => f({ type: "end" })); } }; };
    const session = makeSession({ baseLayer: { framebufferWidth: 1080, framebufferHeight: 2400 } });
    let deletedAfterEnd = 0;
    let currentFrameSession = session;
    const frame = () => ({
        session: currentFrameSession,
        trackedAnchors: new Set(anchors.filter((a) => !a.deleted)),
        createAnchor(t) { if (anchorFail) return Promise.reject(new Error("no")); const owner = currentFrameSession; const a = { at: t.position, d0: Object.assign({}, drift), anchorSpace: {}, deleted: false, delete() { if (owner.ended) deletedAfterEnd++; this.deleted = true; } }; anchors.push(a); return Promise.resolve(a); },
        getPose(space) { const a = anchors.find((x) => x.anchorSpace === space); const h = (drift.yaw - a.d0.yaw) / 2; return { transform: { position: { x: a.at.x + drift.x - a.d0.x, y: a.at.y + drift.y - a.d0.y, z: a.at.z + drift.z - a.d0.z }, orientation: { x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) } } }; }
    });
    const tick = async (n = 1) => { for (let i = 0; i < n; i++) { clock += 33; ar.onWebXRFrame(clock, frame()); await null; await null; } };

    ar.presentedScene = scene; ar.currentSession = session;
    ar.dispatchEvent({ type: "status", status: "session-started" });
    assert(scene.scenePivot.visible === false && attrs.has("data-plattar-placing"), "model hidden + floor hint shown when session starts");
    await tick(5);
    assert(ar.rendered.visible === false, "still hidden while no floor found");
    ar.floorFound = true; await tick(1);
    assert(ar.rendered.visible === true && ar.rendered.y === -1.4 && !attrs.has("data-plattar-placing"), "placed straight on the floor on the frame it was found (no drop), hint hidden");
    assert(ar.placementComplete === true && ar.placementBox.show === false && scene.shadow === 0.8, "model-viewer's placed state applied (box hidden, shadow on)");
    await tick(1);
    assert(anchors.length === 1 && stab.state.anchored, "anchor created once settled");
    assert(stab.state.framebuffer === "1080x2400", "debug readout reads framebuffer size");
    drift = { x: 0.05, y: -0.01, z: 0.02, yaw: 0.03 }; await tick(1);
    assert(Math.abs(ar.rendered.x - 0.05) < 1e-9 && Math.abs(ar.rendered.y + 1.41) < 1e-9 && Math.abs(ar.rendered.z + 2.18) < 1e-9 && Math.abs(ar.rendered.yaw - 0.33) < 1e-9, "model follows ARCore's anchor correction on the same frame (no smoothing lag)");
    // user drags
    ar.isTranslating = true; ar.goalPosition.x += 0.5; await tick(1);
    assert(anchors[0].deleted && !stab.state.anchored, "anchor released when the user moves the model");
    await tick(3); ar.isTranslating = false; await tick(30);
    assert(anchors.length === 2 && stab.state.anchored && Math.abs(anchors[1].at.x - 0.55) < 1e-4, "re-pinned where the user left it");
    // model-viewer changes the goal by itself (e.g. one-finger turn)
    ar.goalYaw += 0.5; await tick(1);
    assert(anchors[1].deleted, "model-viewer's own move releases the anchor");
    await tick(40);
    assert(anchors.length === 3 && stab.state.anchored, "re-pinned after the turn settles");
    // Chrome ends the session first, then model-viewer reports not-presenting
    session.end();
    ar.dispatchEvent({ type: "status", status: "not-presenting" });
    assert(!anchors[2].deleted && deletedAfterEnd === 0 && scene.scenePivot.visible === true && !stab.state.anchored, "exit: anchor let go WITHOUT delete() after the session ended (Chrome crash), model visible again");

    // --- session 2: no floor found, anchors unsupported
    const session2 = makeSession({});
    currentFrameSession = session2;
    ar.currentSession = session2; ar.placed = false; ar.floorFound = false; anchorFail = true;
    const frame2 = () => Object.assign(frame(), { session: session2 });
    const tick2 = async (n = 1) => { for (let i = 0; i < n; i++) { clock += 33; ar.onWebXRFrame(clock, frame2()); await null; await null; } };
    ar.dispatchEvent({ type: "status", status: "session-started" });
    await tick2(5); assert(ar.rendered.visible === false, "session 2 hidden while searching");
    clock += 10001; await tick2(1);
    assert(ar.rendered.visible === true && !attrs.has("data-plattar-placing"), "no floor after 10s: model shown where model-viewer placed it");
    await tick2(10);
    assert(!stab.state.anchored && stab.state.anchorsSupported === false, "anchor failures: gives up after 3 and runs as stock model-viewer");
    session2.end();
    ar.dispatchEvent({ type: "status", status: "not-presenting" });

    // --- session 3: the session ends while an anchor is still being made
    const session3 = makeSession({});
    currentFrameSession = session3; anchorFail = false;
    let resolveLate = null;
    const frame3 = () => Object.assign(frame(), { session: session3, createAnchor(t) { const a = { at: t.position, d0: Object.assign({}, drift), anchorSpace: {}, deleted: false, delete() { if (session3.ended) deletedAfterEnd++; this.deleted = true; } }; anchors.push(a); return new Promise((r) => { resolveLate = () => r(a); }); } });
    const tick3 = async (n = 1) => { for (let i = 0; i < n; i++) { clock += 33; ar.onWebXRFrame(clock, frame3()); await null; await null; } };
    ar.currentSession = session3; ar.placed = false; ar.floorFound = true;
    ar.dispatchEvent({ type: "status", status: "session-started" });
    await tick3(3);
    assert(typeof resolveLate === "function", "session 3: anchor requested once placed");
    session3.end();
    ar.dispatchEvent({ type: "status", status: "not-presenting" });
    resolveLate(); await null; await null; await null;
    assert(deletedAfterEnd === 0 && !stab.state.anchored, "anchor that arrives after the session ended is left alone (no delete(), not used)");
})().catch((e) => { console.log("ERROR", e); process.exitCode = 1; });
