import { ARViewer } from "./ar-viewer";
import SceneViewer from "./scene-viewer";
import { clearWebXRError, installWebXRStabiliser, lastWebXRError, PLACING_ATTRIBUTE, requestWebXRAnchors, WebXRStabiliser } from "./webxr-stabiliser";
import { debugLog, debugLogHeartbeat, debugLogStart, isDebugLogOn, showPreviousDebugLog } from "./webxr-debug-log";

/**
 * Google's <model-viewer> web component renders the model and runs the WebXR (immersive-ar) session.
 * It is only fetched when a WebXR viewer is prepared, so pages that never use Android WebXR AR never load it.
 */
const MODEL_VIEWER_SRC: string = "https://cdn.jsdelivr.net/npm/@google/model-viewer@4.4.0/dist/model-viewer.min.js";

const ROOT_ID: string = "plattar-webxr-viewer";
const STYLE_ID: string = "plattar-webxr-viewer-style";

// how many prepared models stay loaded in the page. Each one holds a decoded model (a configured product can take
// hundreds of MB once its textures are decoded), so only the latest configuration is kept: phones kill the page
// when it runs out of memory
const MAX_PREPARED: number = 1;

/**
 * Window event telling the host page whether a WebXR AR session is showing, so it can pause its own 3D rendering
 * meanwhile (detail: { presenting: boolean })
 */
export const PRESENTING_EVENT: string = "plattar-webxr-presenting";

/**
 * SUP-40 / PLAT-713: WebXR AR started inside an iframe crashes Chrome on Android when the session closes ("Aw,
 * Snap!"); on a full page it closes cleanly. When the page above this frame runs installWebXRHost() (see
 * webxr-host), the AR session is handed to it: prepare / start are sent there and that page runs AR full page.
 */
export const HOST_PROBE: string = "plattar-webxr-host-probe";
export const HOST_CAPABLE: string = "plattar-webxr-host-capable";
export const HOST_PREPARE: string = "plattar-webxr-prepare";
export const HOST_PREPARED: string = "plattar-webxr-prepared";
export const HOST_START: string = "plattar-webxr-start";
export const HOST_PRESENTING: string = "plattar-webxr-presenting";

// how long a framed page waits for the page above to answer that it can host AR (asked once per page)
const HOST_PROBE_WAIT_MS: number = 1500;

function announcePresenting(presenting: boolean): void {
    try {
        window.dispatchEvent(new CustomEvent(PRESENTING_EVENT, { detail: { presenting: presenting } }));
    }
    catch (_err) {
        // no CustomEvent support, the host page just keeps rendering
    }
}

// how long prepare() (and so the AR launcher's init) waits for the model before reporting ready anyway
const PREPARE_WAIT_MS: number = 30000;

/**
 * True while Chrome still counts the last tap (transient user activation), so AR can start without another tap.
 * Browsers without the UserActivation API are assumed active.
 */
function hasTapActivation(): boolean {
    const activation: any = (<any>navigator).userActivation;

    return activation && typeof activation.isActive === "boolean" ? activation.isActive : true;
}

/**
 * ?plattar_ar_debug=1 shows frame rate, render size and placement / anchor state while in AR (for device testing)
 */
function isDebug(): boolean {
    try {
        return new URLSearchParams(window.location.search).get("plattar_ar_debug") === "1";
    }
    catch (_err) {
        return false;
    }
}

/**
 * True when this page runs inside an iframe (e.g. a configurator embedded on another site)
 */
function isFramed(): boolean {
    try {
        return window.self !== window.top;
    }
    catch (_err) {
        return true;
    }
}

interface PreparedModel {
    readonly element: any;
    readonly loaded: Promise<boolean>;
    isLoaded: boolean;
}

/**
 * Android AR through Chrome's WebXR (immersive-ar) instead of Google's Scene Viewer app.
 *
 * The journey mirrors Scene Viewer: tapping AR opens a full screen camera view with the model placed on the
 * floor (or a wall for vertical scenes) at its real size, a close button in the top left, the optional
 * title/subtitle banner with a "Visit" button at the bottom, and closing returns to the page exactly as it was.
 *
 * Browsers without WebXR AR support (or if model-viewer fails to load) use Scene Viewer exactly as before.
 */
export default class WebXRViewer extends ARViewer {
    public isVertical: boolean = false;

    /**
     * The page to open in a new tab when AR can't start inside an iframe (WebXR not allowed or refused there):
     * AR then opens full page, where it works. A host page (e.g. the renderer's configurator) sets this to a page
     * showing the same configuration; otherwise this frame's own page is used.
     */
    public static newTabUrl: string | null = null;

    /**
     * Where the banner's "Visit" button goes. null uses this page (composedActionURL); a host page running AR for a
     * renderer frame passes the frame's link here.
     */
    public actionUrl: string | null = null;

    // the page above this frame when it hosts AR (null when it doesn't, undefined until known)
    private static _hostWindow: Window | null | undefined = undefined;
    private static _hostCheck: Promise<Window | null> | null = null;

    private static _supported: boolean | null = null;
    // set once a WebXR session failed on this page (model-viewer won't try WebXR again), later taps use Scene Viewer
    private static _blocked: boolean = false;
    private static _supportCheck: Promise<boolean> | null = null;
    private static _library: Promise<boolean> | null = null;
    private static readonly _prepared: Map<string, PreparedModel> = new Map();
    private static _stabiliser: WebXRStabiliser | null = null;

    private _sessionStarted: boolean = false;

    constructor() {
        super();
        this.isVertical = false;
    }

    public get nodeType(): string {
        return "WebXR";
    }

    public get device(): string {
        return "android";
    }

    /**
     * Starts the WebXR support check, model-viewer download and model download so a later tap can open AR
     * straight away (Chrome only lets a page start AR shortly after a tap).
     */
    public override prepare(): Promise<void> {
        if (!this.modelUrl) {
            return Promise.resolve();
        }

        return WebXRViewer.detectHost().then((host: Window | null) => {
            return host ? this._prepareOnHost(host) : this._prepareHere();
        }).catch(() => undefined);
    }

    private _prepareHere(): Promise<void> {
        return WebXRViewer.checkSupport().then((supported: boolean) => {
            if (!supported || !this.modelUrl) {
                return;
            }

            const prepared: PreparedModel = this._prepareModel(this.modelUrl);

            // wait for the model so the AR button only enables once AR can open from the tap, capped so a very
            // slow model can't hold the page (start() then waits for it)
            const cap: Promise<boolean> = new Promise<boolean>((accept) => setTimeout(() => accept(false), PREPARE_WAIT_MS));

            return Promise.race([prepared.loaded, cap]).then(() => undefined);
        }).catch(() => undefined);
    }

    public start(): void {
        if (!this.modelUrl) {
            throw new Error("WebXRViewer.start() - model url not set, use WebXRViewer.modelUrl");
        }

        // the page above runs AR for this frame
        if (WebXRViewer._hostWindow) {
            this._startOnHost(WebXRViewer._hostWindow);
            return;
        }

        // not known yet (start() without prepare()): ask, then start here or there
        if (WebXRViewer._hostWindow === undefined && isFramed()) {
            WebXRViewer.detectHost().then((host: Window | null) => {
                if (host) {
                    this._startOnHost(host);
                }
                else {
                    this._startHere();
                }
            });

            return;
        }

        this._startHere();
    }

    private _startHere(): void {
        debugLogStart("AR start, " + (isFramed() ? "inside a frame" : "full page") + ", model " + String(this.modelUrl).split("/").slice(-2).join("/"));

        // known unsupported (or WebXR already failed on this page)
        if (WebXRViewer._supported === false || WebXRViewer._blocked) {
            this._unavailable();
            return;
        }

        // support check still running (start() called without prepare(), or very quickly after it)
        if (WebXRViewer._supported === null) {
            WebXRViewer.checkSupport().then((supported: boolean) => {
                if (supported) {
                    this._startWebXR();
                }
                else {
                    this._unavailable();
                }
            });

            return;
        }

        this._startWebXR();
    }

    /**
     * The page above this frame when it hosts AR for it (see webxr-host), null otherwise. Asked once per page.
     */
    public static detectHost(): Promise<Window | null> {
        if (WebXRViewer._hostCheck) {
            return WebXRViewer._hostCheck;
        }

        if (!isFramed()) {
            WebXRViewer._hostWindow = null;
            WebXRViewer._hostCheck = Promise.resolve(null);

            return WebXRViewer._hostCheck;
        }

        WebXRViewer._hostCheck = new Promise<Window | null>((accept) => {
            const parent: Window = window.parent;
            let done: boolean = false;
            let timer: number = 0;

            const onMessage = (event: MessageEvent): void => {
                if (event.source === parent && event.data && event.data.type === HOST_CAPABLE) {
                    finish(parent);
                }
            };

            const finish = (host: Window | null): void => {
                if (done) {
                    return;
                }

                done = true;
                window.removeEventListener("message", onMessage);
                window.clearTimeout(timer);

                WebXRViewer._hostWindow = host;

                if (host) {
                    // the host reports when its AR shows / closes: pass it on so this page pauses its 3D view
                    window.addEventListener("message", (event: MessageEvent) => {
                        if (event.source === host && event.data && event.data.type === HOST_PRESENTING) {
                            announcePresenting(Boolean(event.data.presenting));
                        }
                    });
                }

                accept(host);
            };

            window.addEventListener("message", onMessage);
            timer = window.setTimeout(() => finish(null), HOST_PROBE_WAIT_MS);

            try {
                parent.postMessage({ type: HOST_PROBE }, "*");
            }
            catch (_err) {
                finish(null);
            }
        });

        return WebXRViewer._hostCheck;
    }

    private _hostMessage(type: string, id: string | null): any {
        const banner = this.banner;

        return {
            type: type,
            id: id,
            modelUrl: this.modelUrl,
            banner: banner ? { title: banner.title, subtitle: banner.subtitle, button: banner.button } : null,
            isVertical: this.isVertical,
            actionUrl: this.actionUrl || this.composedActionURL
        };
    }

    /**
     * Has the host page download the model so AR opens straight from the tap; resolves once it is ready (capped)
     */
    private _prepareOnHost(host: Window): Promise<void> {
        const id: string = Math.random().toString(36).slice(2);

        return new Promise<void>((accept) => {
            let timer: number = 0;

            const onMessage = (event: MessageEvent): void => {
                if (event.source === host && event.data && event.data.type === HOST_PREPARED && event.data.id === id) {
                    done();
                }
            };

            const done = (): void => {
                window.removeEventListener("message", onMessage);
                window.clearTimeout(timer);
                accept();
            };

            window.addEventListener("message", onMessage);
            timer = window.setTimeout(done, PREPARE_WAIT_MS);

            host.postMessage(this._hostMessage(HOST_PREPARE, id), "*");
        });
    }

    private _startOnHost(host: Window): void {
        host.postMessage(this._hostMessage(HOST_START, null), "*");
    }

    /**
     * True when this browser can run a WebXR immersive-ar session. Cached for the page.
     */
    public static checkSupport(): Promise<boolean> {
        if (WebXRViewer._supportCheck) {
            return WebXRViewer._supportCheck;
        }

        const xr: any = (<any>navigator).xr;

        if (!xr || typeof xr.isSessionSupported !== "function") {
            WebXRViewer._supported = false;
            WebXRViewer._supportCheck = Promise.resolve(false);

            return WebXRViewer._supportCheck;
        }

        WebXRViewer._supportCheck = Promise.resolve()
            .then(() => xr.isSessionSupported("immersive-ar"))
            .then((supported: boolean) => Boolean(supported))
            .catch(() => false)
            .then((supported: boolean) => {
                WebXRViewer._supported = supported;
                return supported;
            });

        return WebXRViewer._supportCheck;
    }

    private static _loadLibrary(): Promise<boolean> {
        if (WebXRViewer._library) {
            return WebXRViewer._library;
        }

        WebXRViewer._library = new Promise<boolean>((accept) => {
            if (customElements.get("model-viewer")) {
                return accept(true);
            }

            const script: HTMLScriptElement = document.createElement("script");
            script.type = "module";
            script.src = MODEL_VIEWER_SRC;
            script.onerror = () => accept(false);

            document.head.appendChild(script);

            customElements.whenDefined("model-viewer").then(() => accept(true));
        });

        return WebXRViewer._library;
    }

    private _prepareModel(modelUrl: string): PreparedModel {
        const existing: PreparedModel | undefined = WebXRViewer._prepared.get(modelUrl);

        if (existing) {
            return existing;
        }

        const root: HTMLElement = WebXRViewer._root();
        const element: any = document.createElement("model-viewer");

        element.setAttribute("ar", "");
        element.setAttribute("ar-modes", "webxr");
        element.setAttribute("ar-placement", this.isVertical ? "wall" : "floor");
        // Scene Viewer was launched with resizable=false, keep the model at its real size
        element.setAttribute("ar-scale", "fixed");
        // fixed studio lighting: camera light estimation (xr-environment) starts dark and brightens over a few seconds
        element.setAttribute("environment-image", "neutral");
        element.setAttribute("shadow-intensity", "1");
        element.setAttribute("loading", "eager");
        element.setAttribute("reveal", "auto");
        element.setAttribute("interaction-prompt", "none");
        element.setAttribute("alt", this.banner ? this.banner.subtitle : "3D model");
        element.className = "plattar-webxr-model";

        // we start AR ourselves, hide model-viewer's own AR button
        const hiddenButton: HTMLElement = document.createElement("span");
        hiddenButton.setAttribute("slot", "ar-button");
        hiddenButton.style.display = "none";
        element.appendChild(hiddenButton);

        // close button (top left, like Scene Viewer)
        const exit: HTMLButtonElement = document.createElement("button");
        exit.setAttribute("slot", "exit-webxr-ar-button");
        exit.className = "plattar-webxr-exit";
        exit.setAttribute("aria-label", "Close AR");
        exit.innerHTML = CLOSE_ICON;
        element.appendChild(exit);

        // shown while ARCore looks for the floor / wall, the model appears once it's found (see webxr-stabiliser)
        const hint: HTMLElement = document.createElement("div");
        hint.className = "plattar-webxr-hint";
        hint.textContent = this.isVertical ? "Point your phone at a wall and move it slowly" : "Point your phone at the floor and move it slowly";
        element.appendChild(hint);

        if (isDebug()) {
            const debug: HTMLElement = document.createElement("div");
            debug.className = "plattar-webxr-debug";
            element.appendChild(debug);
        }

        // optional banner (title, subtitle and "Visit", like Scene Viewer's link banner)
        const banner = this.banner;

        if (banner) {
            const card: HTMLElement = document.createElement("div");
            card.className = "plattar-webxr-banner";

            const text: HTMLElement = document.createElement("div");
            text.className = "plattar-webxr-banner-text";

            const title: HTMLElement = document.createElement("div");
            title.className = "plattar-webxr-banner-title";
            title.textContent = banner.title;

            const subtitle: HTMLElement = document.createElement("div");
            subtitle.className = "plattar-webxr-banner-subtitle";
            subtitle.textContent = banner.subtitle;

            text.appendChild(title);
            text.appendChild(subtitle);

            const visit: HTMLButtonElement = document.createElement("button");
            visit.className = "plattar-webxr-banner-button";
            visit.textContent = banner.button;

            const actionURL: string = this.actionUrl || this.composedActionURL;

            visit.addEventListener("click", (event: Event) => {
                event.stopPropagation();
                window.location.assign(actionURL);
            });

            card.appendChild(text);
            card.appendChild(visit);
            element.appendChild(card);
        }

        const prepared: PreparedModel = {
            element: element,
            isLoaded: false,
            loaded: WebXRViewer._loadLibrary().then((ok: boolean) => {
                if (!ok) {
                    return false;
                }

                // steadier placement and tracking (no-op if model-viewer's internals aren't as expected)
                requestWebXRAnchors();
                WebXRViewer._stabiliser = installWebXRStabiliser(element);

                return new Promise<boolean>((accept) => {
                    element.addEventListener("load", () => accept(true), { once: true });
                    element.addEventListener("error", () => accept(false), { once: true });
                    element.setAttribute("src", modelUrl);
                });
            }).then((ok: boolean) => {
                prepared.isLoaded = ok;
                return ok;
            })
        };

        root.querySelector(".plattar-webxr-models")!.appendChild(element);
        WebXRViewer._prepared.set(modelUrl, prepared);

        // keep only the most recent prepared models in the page, never the one showing right now
        while (WebXRViewer._prepared.size > MAX_PREPARED) {
            const showing: boolean = WebXRViewer._isShowing(root);
            const oldestKey: string | undefined = Array.from(WebXRViewer._prepared.keys()).find((key: string) => {
                const candidate: PreparedModel | undefined = WebXRViewer._prepared.get(key);

                return key !== modelUrl && !(showing && candidate && candidate.element.classList.contains("plattar-webxr-current"));
            });

            if (!oldestKey) {
                break;
            }

            const oldest: PreparedModel | undefined = WebXRViewer._prepared.get(oldestKey);

            WebXRViewer._prepared.delete(oldestKey);

            if (oldest) {
                WebXRViewer._unload(oldest.element);
            }
        }

        return prepared;
    }

    private _startWebXR(): void {
        const modelUrl: string = <string>this.modelUrl;
        const prepared: PreparedModel = this._prepareModel(modelUrl);
        const root: HTMLElement = WebXRViewer._root();

        this._sessionStarted = false;

        WebXRViewer._show(root, prepared.element);

        const onStatus = (event: any) => {
            const status: string = event && event.detail ? event.detail.status : "";

            debugLog("ar-status " + status);

            if (status === "session-started") {
                this._sessionStarted = true;
                // the model (and its close button / banner) only show once the camera view is up, like Scene Viewer
                root.classList.add("plattar-webxr-presenting");
                WebXRViewer._setOverlay(root, "hidden");
                prepared.element.setAttribute("autoplay", "");

                try { prepared.element.play(); } catch (_err) { /* model has no animation */ }

                startDebug();

                // the host page can pause its own 3D view while AR shows
                announcePresenting(true);

                return;
            }

            if (status === "not-presenting" && this._sessionStarted) {
                // back from AR, return to the page as it was
                cleanup();
                return;
            }

            if (status === "failed") {
                // model-viewer blocks WebXR for the rest of the page after a failed session, so every later tap
                // on this page goes to Scene Viewer. Opening Scene Viewer needs a tap of its own.
                WebXRViewer._blocked = true;

                if (this._sessionStarted) {
                    cleanup();
                }
                else {
                    WebXRViewer._showFailed(root);
                }
            }
        };

        let debugTimer: number = 0;

        const startDebug = () => {
            const readout: HTMLElement | null = prepared.element.querySelector(".plattar-webxr-debug");

            if (!readout || debugTimer) {
                return;
            }

            const update = () => {
                const state = WebXRViewer._stabiliser ? WebXRViewer._stabiliser.state : null;

                readout.textContent = state ?
                    state.fps + " fps · " + (state.framebuffer || "?") + " @" + state.framebufferScale.toFixed(2) +
                    " · " + (state.placed ? "placed" : "finding floor") +
                    " · " + (state.anchored ? "anchored" : (state.anchorsSupported ? "not anchored" : "no anchors")) :
                    "stabiliser off";
            };

            update();
            debugTimer = window.setInterval(update, 500);
        };

        const cleanup = () => {
            if (debugTimer) {
                window.clearInterval(debugTimer);
                debugTimer = 0;
            }

            prepared.element.removeEventListener("ar-status", onStatus);
            prepared.element.removeAttribute("autoplay");

            try { prepared.element.pause(); } catch (_err) { /* model has no animation */ }

            debugLog("closing: hiding AR layer");
            WebXRViewer._hide(root);
            announcePresenting(false);
            debugLog("closed: 3D view told to resume");
            debugLogHeartbeat();
        };

        prepared.element.addEventListener("ar-status", onStatus);

        // overlay buttons, each one runs inside its own tap:
        // close goes back to the page, "Tap to view in AR" starts the session once the model has downloaded,
        // "Open in Google AR" uses Scene Viewer when WebXR couldn't start
        this._wireOverlay(root, cleanup);

        const tap: HTMLElement | null = root.querySelector(".plattar-webxr-tap");

        if (tap) {
            tap.onclick = () => {
                WebXRViewer._setOverlay(root, "loading");
                this._activate(prepared);
            };
        }

        if (prepared.isLoaded) {
            if (!prepared.element.canActivateAR) {
                // model-viewer can't run WebXR here after all
                WebXRViewer._blocked = true;

                if (WebXRViewer._newTabTarget()) {
                    WebXRViewer._showFailed(root, "WebXR AR isn't available in this frame");
                }
                else {
                    // use Scene Viewer as before (still inside the tap)
                    cleanup();
                    this._startSceneViewer();
                }

                return;
            }

            // A WebXR attempt without a live tap fails and blocks WebXR for the page, so only start AR while
            // Chrome still counts the tap (e.g. a host page that prepared AR after the tap took too long)
            if (hasTapActivation()) {
                this._activate(prepared);
            }
            else {
                WebXRViewer._setOverlay(root, "tap");
            }

            return;
        }

        // The model is still downloading (normally the launcher waits for it, see prepare()). Open AR as soon as
        // it's ready while the tap still counts, otherwise ask for one more tap.
        WebXRViewer._setOverlay(root, "loading");

        // a large model on a slow connection can take a while: keep showing "Preparing AR" (the close button
        // stays available) rather than reporting AR as unavailable; only a real load error shows the failed state
        prepared.loaded.then((ok: boolean) => {
            if (!WebXRViewer._isShowing(root)) {
                return;
            }

            if (ok || prepared.isLoaded) {
                if (!prepared.element.canActivateAR) {
                    WebXRViewer._showFailed(root, "WebXR AR isn't available in this frame");
                }
                else if (hasTapActivation()) {
                    this._activate(prepared);
                }
                else {
                    WebXRViewer._setOverlay(root, "tap");
                }

                return;
            }

            // model-viewer or the model failed to load
            WebXRViewer._showFailed(root, "The 3D model couldn't load");
        });
    }

    /**
     * Asks model-viewer to start the WebXR session, always from inside a tap. Chrome may first show its own
     * camera/AR permission prompt; the session then starts (ar-status "session-started") or fails
     * (ar-status "failed"), both handled in _startWebXR.
     */
    private _activate(prepared: PreparedModel): void {
        clearWebXRError();
        debugLog("requesting AR session");

        try {
            const result: any = prepared.element.activateAR();

            if (result && typeof result.catch === "function") {
                result.catch(() => { /* reported through ar-status "failed" */ });
            }
        }
        catch (_err) {
            // reported through ar-status "failed"
        }
    }

    /**
     * WebXR can't run here (not supported, not allowed in this iframe, or it already failed on this page). Inside an
     * iframe, offer to open AR full page in a new tab (Scene Viewer as a second option); otherwise use Scene Viewer.
     */
    private _unavailable(): void {
        if (!WebXRViewer._newTabTarget()) {
            this._startSceneViewer();
            return;
        }

        const root: HTMLElement = WebXRViewer._root();

        WebXRViewer._show(root, null);
        this._wireOverlay(root, () => WebXRViewer._hide(root));
        WebXRViewer._showFailed(root, WebXRViewer._supported === false ? "WebXR AR isn't available in this frame" : null);
    }

    /**
     * Close, "Open AR in a new tab" and "Open in Google AR" buttons, each one runs inside its own tap
     */
    private _wireOverlay(root: HTMLElement, cleanup: () => void): void {
        const cancel: HTMLElement | null = root.querySelector(".plattar-webxr-cancel");
        const newTab: HTMLElement | null = root.querySelector(".plattar-webxr-newtab");
        const fallback: HTMLElement | null = root.querySelector(".plattar-webxr-fallback");

        if (cancel) {
            cancel.onclick = () => cleanup();
        }

        if (newTab) {
            newTab.onclick = () => {
                const url: string | null = WebXRViewer._newTabTarget();

                cleanup();

                if (url) {
                    window.open(url, "_blank");
                }
            };
        }

        if (fallback) {
            fallback.onclick = () => {
                cleanup();
                this._startSceneViewer();
            };
        }
    }

    /**
     * Where "Open AR in a new tab" goes, null outside an iframe (a new tab wouldn't change anything there)
     */
    private static _newTabTarget(): string | null {
        if (!isFramed()) {
            return null;
        }

        return WebXRViewer.newTabUrl || window.location.href;
    }

    /**
     * The "AR couldn't start" screen, with the reason Chrome gave (helps device testing) and a new tab option in iframes
     */
    private static _showFailed(root: HTMLElement, fallbackReason: string | null = null): void {
        const reason: HTMLElement | null = root.querySelector(".plattar-webxr-reason");
        const newTab: HTMLElement | null = root.querySelector(".plattar-webxr-newtab");
        const hasNewTab: boolean = Boolean(WebXRViewer._newTabTarget());

        if (reason) {
            reason.textContent = lastWebXRError() || fallbackReason || "";
        }

        if (newTab) {
            newTab.style.display = hasNewTab ? "block" : "none";
        }

        root.classList.toggle("plattar-webxr-has-newtab", hasNewTab);
        WebXRViewer._setOverlay(root, "failed");
    }

    private _startSceneViewer(): void {
        const viewer: SceneViewer = new SceneViewer();
        viewer.modelUrl = this.modelUrl;
        viewer.banner = this.banner;
        viewer.isVertical = this.isVertical;
        viewer.start();
    }

    /**
     * The page level container: one hidden full screen layer holding the prepared models plus the
     * loading / "tap to view in AR" overlay shown before the AR session starts.
     */
    private static _root(): HTMLElement {
        let root: HTMLElement | null = document.getElementById(ROOT_ID);

        if (root) {
            return root;
        }

        WebXRViewer._injectStyle();

        root = document.createElement("div");
        root.id = ROOT_ID;
        root.setAttribute("aria-hidden", "true");
        root.innerHTML =
            '<div class="plattar-webxr-models"></div>' +
            '<div class="plattar-webxr-overlay" data-state="hidden">' +
            '<button class="plattar-webxr-cancel" aria-label="Close">' + CLOSE_ICON + '</button>' +
            '<div class="plattar-webxr-loading"><div class="plattar-webxr-spinner"></div><div>Preparing AR…</div></div>' +
            '<button class="plattar-webxr-tap">Tap to view in AR</button>' +
            '<div class="plattar-webxr-failed"><div>AR couldn’t start in this browser.</div>' +
            '<div class="plattar-webxr-reason"></div>' +
            '<button class="plattar-webxr-newtab">Open AR in a new tab</button>' +
            '<button class="plattar-webxr-fallback">Open in Google AR</button></div>' +
            '</div>';

        document.body.appendChild(root);

        return root;
    }

    private static _show(root: HTMLElement, element: any | null): void {
        root.classList.add("plattar-webxr-active");
        root.setAttribute("aria-hidden", "false");

        root.querySelectorAll(".plattar-webxr-model").forEach((node: Element) => {
            node.classList.toggle("plattar-webxr-current", node === element);
        });
    }

    /**
     * Frees a prepared model: clearing src makes model-viewer dispose its model (geometry and decoded textures)
     */
    private static _unload(element: any): void {
        try {
            element.removeAttribute("src");
        }
        catch (_err) {
            // removed below anyway
        }

        if (element.parentNode) {
            element.parentNode.removeChild(element);
        }
    }

    private static _hide(root: HTMLElement): void {
        root.classList.remove("plattar-webxr-active");
        root.classList.remove("plattar-webxr-presenting");
        root.setAttribute("aria-hidden", "true");
        WebXRViewer._setOverlay(root, "hidden");
    }

    private static _isShowing(root: HTMLElement): boolean {
        return root.classList.contains("plattar-webxr-active");
    }

    private static _setOverlay(root: HTMLElement, state: "hidden" | "loading" | "tap" | "failed"): void {
        const overlay: HTMLElement | null = root.querySelector(".plattar-webxr-overlay");

        if (overlay) {
            overlay.setAttribute("data-state", state);
        }
    }

    private static _injectStyle(): void {
        if (document.getElementById(STYLE_ID)) {
            return;
        }

        const style: HTMLStyleElement = document.createElement("style");
        style.id = STYLE_ID;
        style.textContent = STYLE;
        document.head.appendChild(style);
    }
}

const CLOSE_ICON: string = '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path fill="currentColor" d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>';

const STYLE: string = `
#${ROOT_ID} { position: fixed; inset: 0; z-index: 2147483647; visibility: hidden; pointer-events: none; }
#${ROOT_ID}.plattar-webxr-active { visibility: visible; pointer-events: auto; }
#${ROOT_ID} .plattar-webxr-models { position: absolute; inset: 0; }
#${ROOT_ID} .plattar-webxr-model { position: absolute; inset: 0; width: 100%; height: 100%; background: transparent; visibility: hidden; }
#${ROOT_ID}.plattar-webxr-active .plattar-webxr-model.plattar-webxr-current { visibility: visible; opacity: 0; }
#${ROOT_ID}.plattar-webxr-presenting .plattar-webxr-model.plattar-webxr-current { opacity: 1; }
#${ROOT_ID} .plattar-webxr-overlay { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; flex-direction: column; gap: 20px; background: rgba(0, 0, 0, 0.72); color: #fff; font: 500 16px/1.4 Roboto, "Segoe UI", system-ui, sans-serif; }
#${ROOT_ID} .plattar-webxr-overlay[data-state="loading"], #${ROOT_ID} .plattar-webxr-overlay[data-state="tap"], #${ROOT_ID} .plattar-webxr-overlay[data-state="failed"] { display: flex; }
#${ROOT_ID} .plattar-webxr-failed { display: none; flex-direction: column; align-items: center; gap: 16px; padding: 0 24px; text-align: center; }
#${ROOT_ID} .plattar-webxr-overlay[data-state="failed"] .plattar-webxr-failed { display: flex; }
#${ROOT_ID} .plattar-webxr-fallback, #${ROOT_ID} .plattar-webxr-newtab { padding: 14px 28px; border: 0; border-radius: 24px; background: #fff; color: #202124; font: inherit; font-weight: 600; }
#${ROOT_ID}.plattar-webxr-has-newtab .plattar-webxr-fallback { background: transparent; color: #fff; border: 1px solid rgba(255, 255, 255, 0.6); }
#${ROOT_ID} .plattar-webxr-reason { max-width: 320px; color: rgba(255, 255, 255, 0.7); font-size: 12px; line-height: 1.35; word-break: break-word; }
#${ROOT_ID} .plattar-webxr-reason:empty { display: none; }
#${ROOT_ID} .plattar-webxr-loading { display: none; flex-direction: column; align-items: center; gap: 14px; }
#${ROOT_ID} .plattar-webxr-overlay[data-state="loading"] .plattar-webxr-loading { display: flex; }
#${ROOT_ID} .plattar-webxr-tap { display: none; padding: 14px 28px; border: 0; border-radius: 24px; background: #fff; color: #202124; font: inherit; font-weight: 600; }
#${ROOT_ID} .plattar-webxr-overlay[data-state="tap"] .plattar-webxr-tap { display: block; }
#${ROOT_ID} .plattar-webxr-spinner { width: 40px; height: 40px; border-radius: 50%; border: 4px solid rgba(255, 255, 255, 0.3); border-top-color: #fff; animation: plattar-webxr-spin 0.9s linear infinite; }
@keyframes plattar-webxr-spin { to { transform: rotate(360deg); } }
#${ROOT_ID} .plattar-webxr-cancel, .plattar-webxr-exit { position: absolute; top: 16px; left: 16px; width: 44px; height: 44px; display: flex; align-items: center; justify-content: center; padding: 0; border: 0; border-radius: 50%; background: #fff; color: #202124; box-shadow: 0 2px 6px rgba(0, 0, 0, 0.3); }
.plattar-webxr-hint { position: absolute; left: 50%; bottom: 128px; transform: translateX(-50%); display: none; width: max-content; max-width: calc(100% - 48px); padding: 10px 18px; border-radius: 20px; background: rgba(32, 33, 36, 0.8); color: #fff; font: 500 15px/1.35 Roboto, "Segoe UI", system-ui, sans-serif; text-align: center; pointer-events: none; }
.plattar-webxr-model[${PLACING_ATTRIBUTE}] .plattar-webxr-hint { display: block; }
.plattar-webxr-debug { position: absolute; top: 20px; right: 12px; max-width: calc(100% - 88px); padding: 4px 8px; border-radius: 6px; background: rgba(0, 0, 0, 0.6); color: #fff; font: 12px/1.3 monospace; pointer-events: none; }
.plattar-webxr-banner { position: absolute; left: 12px; right: 12px; bottom: 16px; display: flex; align-items: center; gap: 12px; padding: 12px 12px 12px 16px; border-radius: 12px; background: #fff; color: #202124; font: 400 14px/1.35 Roboto, "Segoe UI", system-ui, sans-serif; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3); }
.plattar-webxr-banner-text { flex: 1; min-width: 0; }
.plattar-webxr-banner-title { font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.plattar-webxr-banner-subtitle { color: #5f6368; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.plattar-webxr-banner-button { flex: none; padding: 10px 18px; border: 0; border-radius: 20px; background: #1a73e8; color: #fff; font: inherit; font-weight: 600; }
`;

// ?plattar_ar_debug=1: show the previous AR session's log (it survives the page being killed) and log page lifecycle
if (typeof window !== "undefined" && isDebugLogOn()) {
    showPreviousDebugLog();

    window.addEventListener("pagehide", () => debugLog("pagehide"));
    document.addEventListener("visibilitychange", () => debugLog("visibility " + document.visibilityState));
}
