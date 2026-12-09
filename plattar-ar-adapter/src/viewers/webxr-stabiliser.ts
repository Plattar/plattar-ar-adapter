/**
 * Steadier WebXR AR on top of Google's <model-viewer> (pinned to 4.4.0, see webxr-viewer.ts).
 *
 * Out of the box model-viewer's phone AR:
 *  - shows the model floating in front of the camera straight away, then drops it onto the first floor
 *    estimate ARCore reports, which reads as the model "jumping" at the start
 *  - keeps the model at fixed session coordinates, so every time ARCore corrects its understanding of the room
 *    the model slides with the correction (Scene Viewer avoids this by pinning the model to an ARCore anchor)
 *
 * This hooks model-viewer's per frame AR update (on its shared renderer) to:
 *  - hide the model until the floor (or wall) is found, then place it there directly, with a hint while searching
 *  - pin the placed model to a WebXR anchor and follow the anchor every frame, re-pinning after the user moves
 *    or turns the model
 *  - cap the AR render resolution on very high resolution screens so the frame rate holds up
 *
 * Everything is feature checked: if model-viewer's internals don't look as expected, or the browser has no WebXR
 * anchors, model-viewer runs unchanged.
 */

// model-viewer's ARStatus values
import { Util } from "../util/util";

const STATUS_SESSION_STARTED: string = "session-started";
const STATUS_OBJECT_PLACED: string = "object-placed";
const STATUS_NOT_PRESENTING: string = "not-presenting";

// model-viewer's phone AR mode (headsets are "world-space")
const SCREEN_SPACE: string = "screen-space";

// shadow strength model-viewer uses once the model sits on the floor
const AR_SHADOW_INTENSITY: number = 0.8;

// show the model anyway if no floor is found in this time (model-viewer's floating placement)
const PLACE_TIMEOUT_MS: number = 10000;

// the model counts as settled (safe to pin) once it is this close to where model-viewer wants it
const SETTLE_DISTANCE: number = 0.0005;
const SETTLE_ANGLE: number = 0.002;

// model-viewer moved the model itself (drag, turn, late floor hit) when its goal differs from ours by this much
const GOAL_CHANGED_DISTANCE: number = 0.0001;
const GOAL_CHANGED_ANGLE: number = 0.0001;

// stop trying to pin after this many failed anchor requests in a session
const MAX_ANCHOR_FAILURES: number = 3;

// AR framebuffer pixel budget, very high resolution phones render AR slightly below native resolution
const MAX_FRAMEBUFFER_PIXELS: number = 2400000;
const MIN_FRAMEBUFFER_SCALE: number = 0.6;

// attribute set on the <model-viewer> element while looking for the floor (the viewer shows its hint)
export const PLACING_ATTRIBUTE: string = "data-plattar-placing";

const MARKER: string = "__plattarStabiliser";

/**
 * Diagnostics for ?plattar_ar_debug=1
 */
export interface WebXRStabiliserState {
    readonly placed: boolean;
    readonly anchored: boolean;
    readonly anchorsSupported: boolean;
    readonly framebufferScale: number;
    readonly framebuffer: string;
    readonly fps: number;
}

/**
 * Installs the stabiliser on the renderer shared by every <model-viewer> on the page. Safe to call repeatedly.
 * Returns the stabiliser, or null if model-viewer's internals are not as expected (AR then runs unchanged).
 */
// why the last WebXR session couldn't start (model-viewer only logs it), shown on the "AR couldn't start" screen
let lastError: string | null = null;

export function lastWebXRError(): string | null {
    return lastError;
}

export function clearWebXRError(): void {
    lastError = null;
}

function recordError(err: any): void {
    try {
        const name: string = err && err.name ? String(err.name) : "Error";
        const message: string = err && err.message ? String(err.message) : String(err);

        lastError = name + ": " + message;
    }
    catch (_err) {
        lastError = "unknown error";
    }
}

const PRESENT_MARKER: string = "__plattarPresentErrors";

/**
 * model-viewer catches a failed AR start (requestSession, reference space, hit test) and only logs it: wrap its
 * present() to keep the reason.
 */
function watchPresentErrors(ar: any): void {
    if (ar[PRESENT_MARKER] || typeof ar.present !== "function") {
        return;
    }

    const original: Function = ar.present;

    ar.present = function (this: any, ...args: any[]): any {
        let result: any;

        try {
            result = original.apply(this, args);
        }
        catch (err) {
            recordError(err);
            throw err;
        }

        return Promise.resolve(result).catch((err: any) => {
            recordError(err);
            throw err;
        });
    };

    ar[PRESENT_MARKER] = true;
}

export function installWebXRStabiliser(element: any): WebXRStabiliser | null {
    try {
        const renderer: any = findRenderer(element);
        const ar: any = renderer ? renderer.arRenderer : null;

        if (!ar || !looksLikeARRenderer(ar)) {
            return null;
        }

        watchPresentErrors(ar);

        if (ar[MARKER]) {
            return ar[MARKER];
        }

        const stabiliser: WebXRStabiliser = new WebXRStabiliser(ar);
        ar[MARKER] = stabiliser;

        return stabiliser;
    }
    catch (_err) {
        return null;
    }
}

/**
 * Adds the WebXR "anchors" feature to immersive-ar session requests (as an optional feature, so a browser without
 * anchors still starts AR). model-viewer only asks for hit-test, dom-overlay and light-estimation.
 */
/**
 * ?plattar_ar_anchors=0 turns WebXR anchors off (device testing)
 */
function anchorsTurnedOff(): boolean {
    try {
        return Util.isPlattarPage() && new URLSearchParams(window.location.search).get("plattar_ar_anchors") === "0";
    }
    catch (_err) {
        return false;
    }
}

export function requestWebXRAnchors(): void {
    const xr: any = (<any>navigator).xr;

    if (anchorsTurnedOff()) {
        return;
    }

    if (!xr || typeof xr.requestSession !== "function" || xr.requestSession[MARKER]) {
        return;
    }

    const original: Function = xr.requestSession;

    const requestSession: any = function (this: any, mode: string, init?: any): any {
        if (mode === "immersive-ar") {
            const options: any = Object.assign({}, init || {});
            const optional: string[] = Array.isArray(options.optionalFeatures) ? options.optionalFeatures.slice() : [];
            const required: string[] = Array.isArray(options.requiredFeatures) ? options.requiredFeatures : [];

            if (optional.indexOf("anchors") < 0 && required.indexOf("anchors") < 0) {
                optional.push("anchors");
            }

            options.optionalFeatures = optional;

            const result: any = original.call(this, mode, options);

            if (result && typeof result.catch === "function") {
                result.catch((err: any) => recordError(err));
            }

            return result;
        }

        return original.call(this, mode, init);
    };

    requestSession[MARKER] = true;

    try {
        xr.requestSession = requestSession;
    }
    catch (_err) {
        // read only in this browser, AR runs without anchors
    }
}

/**
 * model-viewer keeps its renderer behind a module private Symbol("renderer") getter on the element's prototypes
 */
function findRenderer(element: any): any {
    let proto: any = element ? Object.getPrototypeOf(element) : null;

    while (proto && proto !== HTMLElement.prototype) {
        const symbols: symbol[] = Object.getOwnPropertySymbols(proto);

        for (const symbol of symbols) {
            if (symbol.description === "renderer") {
                const renderer: any = element[symbol];

                if (renderer && renderer.arRenderer) {
                    return renderer;
                }
            }
        }

        proto = Object.getPrototypeOf(proto);
    }

    return null;
}

function looksLikeARRenderer(ar: any): boolean {
    return typeof ar.onWebXRFrame === "function" &&
        typeof ar.addEventListener === "function" &&
        ar.goalPosition && typeof ar.goalPosition.copy === "function" &&
        typeof ar.goalYaw === "number" &&
        ar.threeRenderer && ar.threeRenderer.xr && typeof ar.threeRenderer.xr.getReferenceSpace === "function";
}

/**
 * Rotation about the vertical axis of a (gravity aligned) orientation quaternion
 */
function yawOf(q: { x: number, y: number, z: number, w: number }): number {
    return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.x * q.x + q.y * q.y));
}

function angleBetween(a: number, b: number): number {
    let delta: number = (a - b) % (Math.PI * 2);

    if (delta > Math.PI) {
        delta -= Math.PI * 2;
    }
    else if (delta < -Math.PI) {
        delta += Math.PI * 2;
    }

    return Math.abs(delta);
}

function setYaw(object: any, yaw: number): void {
    object.quaternion.setFromAxisAngle({ x: 0, y: 1, z: 0 }, yaw);
}

export class WebXRStabiliser {
    private readonly _ar: any;

    private _session: any = null;
    private _scene: any = null;
    private _placed: boolean = false;
    private _searchStarted: number = 0;

    private _anchor: any = null;
    private _anchorPending: boolean = false;
    private _anchorFailures: number = 0;
    private _anchorYaw: number = 0;

    // the goal we last wrote into model-viewer, so changes model-viewer makes itself can be told apart
    private _written: { x: number, y: number, z: number, yaw: number } | null = null;

    private _framebufferScale: number = 1;
    private _frames: number = 0;
    private _fpsWindowStart: number = 0;
    private _fps: number = 0;

    constructor(ar: any) {
        this._ar = ar;

        const original: Function = ar.onWebXRFrame;

        ar.onWebXRFrame = (time: number, frame: any) => {
            try {
                this._beforeFrame(frame);
            }
            catch (_err) {
                // never break model-viewer's own frame
            }

            return original.call(ar, time, frame);
        };

        ar.addEventListener("status", (event: any) => {
            try {
                this._onStatus(event ? event.status : "");
            }
            catch (_err) {
                // never break model-viewer's own status handling
            }
        });

        this.applyRenderBudget();
    }

    public get state(): WebXRStabiliserState {
        let framebuffer: string = "";

        try {
            const layer: any = this._session ? this._session.renderState.baseLayer : null;
            framebuffer = layer ? layer.framebufferWidth + "x" + layer.framebufferHeight : "";
        }
        catch (_err) {
            framebuffer = "";
        }

        return {
            placed: this._placed,
            anchored: this._anchor !== null,
            anchorsSupported: this._anchorFailures < MAX_ANCHOR_FAILURES,
            framebufferScale: this._framebufferScale,
            framebuffer: framebuffer,
            fps: this._fps
        };
    }

    /**
     * Renders AR below native resolution on very high resolution screens. Has to be set before a session starts.
     */
    public applyRenderBudget(): void {
        const xr: any = this._ar.threeRenderer.xr;

        if (typeof xr.setFramebufferScaleFactor !== "function" || xr.isPresenting) {
            return;
        }

        const ratio: number = window.devicePixelRatio || 1;
        const pixels: number = (window.screen.width * ratio) * (window.screen.height * ratio);

        this._framebufferScale = pixels > MAX_FRAMEBUFFER_PIXELS ?
            Math.max(MIN_FRAMEBUFFER_SCALE, Math.sqrt(MAX_FRAMEBUFFER_PIXELS / pixels)) : 1;

        xr.setFramebufferScaleFactor(this._framebufferScale);
    }

    private _onStatus(status: string): void {
        if (status === STATUS_SESSION_STARTED) {
            this._startSession();
        }
        else if (status === STATUS_OBJECT_PLACED) {
            this._place();
        }
        else if (status === STATUS_NOT_PRESENTING) {
            this._endSession();
        }
    }

    /**
     * A new AR session: hide the model until the floor is found (before the first AR frame is drawn)
     */
    private _startSession(): void {
        const scene: any = this._ar.presentedScene;

        this._endSession();

        if (!scene || !scene.scenePivot) {
            return;
        }

        this._scene = scene;
        this._session = this._ar.currentSession;
        this._placed = false;
        this._searchStarted = performance.now();
        this._anchorFailures = anchorsTurnedOff() ? MAX_ANCHOR_FAILURES : 0;

        // PLAT-713: an ended session discards its own anchors, and calling XRAnchor.delete() after the session has
        // ended crashes Chrome's page ("Aw, Snap!", null pointer in the renderer). Forget the anchor the moment the
        // session ends, before model-viewer reports not-presenting.
        const session: any = this._session;

        if (session && typeof session.addEventListener === "function") {
            session.addEventListener("end", () => {
                if (this._session === session) {
                    this._forgetAnchor();
                    this._session = null;
                }
            }, { once: true });
        }
        this._frames = 0;
        this._fps = 0;
        this._fpsWindowStart = performance.now();

        scene.scenePivot.visible = false;

        if (scene.element) {
            scene.element.setAttribute(PLACING_ATTRIBUTE, "");
        }
    }

    private _endSession(): void {
        // the session has ended: its anchors are already gone, never delete() them now (crashes Chrome, see above)
        this._forgetAnchor();

        const scene: any = this._scene;

        if (scene) {
            if (scene.scenePivot) {
                scene.scenePivot.visible = true;
            }

            if (scene.element) {
                scene.element.removeAttribute(PLACING_ATTRIBUTE);
            }
        }

        this._scene = null;
        this._session = null;
        this._placed = false;
        this._anchorPending = false;
        this._written = null;
    }

    /**
     * model-viewer found the floor (or wall) and set its goal there: put the model there directly instead of
     * letting it drop from where it was floating, then show it
     */
    private _place(): void {
        const ar: any = this._ar;
        const scene: any = this._scene;

        if (!scene || this._placed || scene !== ar.presentedScene) {
            return;
        }

        const pivot: any = scene.scenePivot;

        pivot.position.copy(ar.goalPosition);
        setYaw(pivot, ar.goalYaw);

        // what model-viewer does itself once the drop finishes
        if (ar.xrMode === SCREEN_SPACE) {
            ar.placementComplete = true;

            if (ar.placementBox) {
                ar.placementBox.show = false;
            }

            if (typeof scene.setShadowIntensity === "function") {
                scene.setShadowIntensity(AR_SHADOW_INTENSITY);
            }
        }

        this._reveal();
    }

    private _reveal(): void {
        const scene: any = this._scene;

        this._placed = true;

        if (scene) {
            scene.scenePivot.visible = true;

            if (scene.element) {
                scene.element.removeAttribute(PLACING_ATTRIBUTE);
            }
        }
    }

    /**
     * Runs before model-viewer's own AR frame: moves the model with its anchor (so ARCore's corrections to its
     * picture of the room move the model with the room), or pins it once it has settled
     */
    private _beforeFrame(frame: any): void {
        const ar: any = this._ar;
        const scene: any = ar.presentedScene;

        if (!scene || !frame || scene !== this._scene || frame.session !== this._session) {
            return;
        }

        this._countFrame();

        if (!this._placed) {
            // no floor found in time, show the model where model-viewer put it
            if (performance.now() - this._searchStarted > PLACE_TIMEOUT_MS) {
                this._reveal();
            }

            return;
        }

        if (this._anchor) {
            if (this._isInteracting(scene) || this._goalChangedByModelViewer()) {
                // the user is moving / turning the model (or model-viewer moved it), let model-viewer move it and
                // pin it again where it ends up
                this._dropAnchor();
            }
            else {
                this._followAnchor(frame, scene);
                return;
            }
        }

        if (!this._anchorPending && this._anchorFailures < MAX_ANCHOR_FAILURES &&
            !this._isInteracting(scene) && this._isSettled(scene)) {
            this._createAnchor(frame);
        }
    }

    private _followAnchor(frame: any, scene: any): void {
        const ar: any = this._ar;
        const anchor: any = this._anchor;

        // not tracked this frame, leave the model where it is
        if (frame.trackedAnchors && !frame.trackedAnchors.has(anchor)) {
            return;
        }

        const pose: any = frame.getPose(anchor.anchorSpace, ar.threeRenderer.xr.getReferenceSpace());

        if (!pose) {
            return;
        }

        const position: any = pose.transform.position;
        const yaw: number = this._anchorYaw + yawOf(pose.transform.orientation);
        const pivot: any = scene.scenePivot;

        // move goal and model together so model-viewer's smoothing doesn't animate the correction
        ar.goalPosition.set(position.x, position.y, position.z);
        pivot.position.set(position.x, position.y, position.z);
        ar.goalYaw = yaw;
        setYaw(pivot, yaw);

        this._written = { x: position.x, y: position.y, z: position.z, yaw: yaw };
    }

    private _createAnchor(frame: any): void {
        const ar: any = this._ar;
        const XRTransform: any = (<any>window).XRRigidTransform;

        if (typeof frame.createAnchor !== "function" || typeof XRTransform !== "function") {
            this._anchorFailures = MAX_ANCHOR_FAILURES;
            return;
        }

        // pin where model-viewer is putting the model (it is within SETTLE_DISTANCE of it already)
        const session: any = this._session;
        const goal: any = ar.goalPosition;
        const at: { x: number, y: number, z: number, yaw: number } = { x: goal.x, y: goal.y, z: goal.z, yaw: ar.goalYaw };

        let request: Promise<any>;

        try {
            request = frame.createAnchor(new XRTransform({ x: at.x, y: at.y, z: at.z }, { x: 0, y: 0, z: 0, w: 1 }), ar.threeRenderer.xr.getReferenceSpace());
        }
        catch (_err) {
            this._anchorFailures++;
            return;
        }

        if (!request || typeof request.then !== "function") {
            this._anchorFailures = MAX_ANCHOR_FAILURES;
            return;
        }

        this._anchorPending = true;

        request.then((anchor: any) => {
            this._anchorPending = false;

            const goal: any = ar.goalPosition;
            const moved: boolean = Math.abs(goal.x - at.x) > GOAL_CHANGED_DISTANCE ||
                Math.abs(goal.y - at.y) > GOAL_CHANGED_DISTANCE ||
                Math.abs(goal.z - at.z) > GOAL_CHANGED_DISTANCE ||
                angleBetween(ar.goalYaw, at.yaw) > GOAL_CHANGED_ANGLE;

            // the session ended while the anchor was being made: it went with the session, leave it alone
            if (session !== this._session || !this._session) {
                return;
            }

            // the model moved (or another anchor won) while this one was being made, the session is still live
            if (moved || this._anchor) {
                WebXRStabiliser._deleteAnchor(anchor);
                return;
            }

            this._anchor = anchor;
            this._anchorYaw = at.yaw;
            this._written = at;
        }, () => {
            this._anchorPending = false;
            this._anchorFailures++;
        });
    }

    /**
     * Deletes the anchor while its session is still live (the user moved the model)
     */
    private _dropAnchor(): void {
        if (this._session) {
            WebXRStabiliser._deleteAnchor(this._anchor);
        }

        this._forgetAnchor();
    }

    /**
     * Lets go of the anchor without deleting it (its session has ended and took the anchor with it)
     */
    private _forgetAnchor(): void {
        this._anchor = null;
        this._written = null;
    }

    private static _deleteAnchor(anchor: any): void {
        try {
            if (anchor && typeof anchor.delete === "function") {
                anchor.delete();
            }
        }
        catch (_err) {
            // already gone with its session
        }
    }

    private _isInteracting(scene: any): boolean {
        const ar: any = this._ar;

        return Boolean(ar.isTranslating || ar.isRotating || ar.isTwoHandInteraction || ar.wasTwoFingering) ||
            scene.scenePivot.parent !== scene;
    }

    private _isSettled(scene: any): boolean {
        const ar: any = this._ar;
        const pivot: any = scene.scenePivot;
        const goal: any = ar.goalPosition;

        return Math.abs(goal.x - pivot.position.x) < SETTLE_DISTANCE &&
            Math.abs(goal.y - pivot.position.y) < SETTLE_DISTANCE &&
            Math.abs(goal.z - pivot.position.z) < SETTLE_DISTANCE &&
            angleBetween(ar.goalYaw, yawOf(pivot.quaternion)) < SETTLE_ANGLE;
    }

    private _goalChangedByModelViewer(): boolean {
        const written: { x: number, y: number, z: number, yaw: number } | null = this._written;

        if (!written) {
            return false;
        }

        const goal: any = this._ar.goalPosition;

        return Math.abs(goal.x - written.x) > GOAL_CHANGED_DISTANCE ||
            Math.abs(goal.y - written.y) > GOAL_CHANGED_DISTANCE ||
            Math.abs(goal.z - written.z) > GOAL_CHANGED_DISTANCE ||
            angleBetween(this._ar.goalYaw, written.yaw) > GOAL_CHANGED_ANGLE;
    }

    private _countFrame(): void {
        this._frames++;

        const now: number = performance.now();
        const elapsed: number = now - this._fpsWindowStart;

        if (elapsed >= 1000) {
            this._fps = Math.round((this._frames * 1000) / elapsed);
            this._frames = 0;
            this._fpsWindowStart = now;
        }
    }
}
