import { ARViewer } from "./ar-viewer";
import SceneViewer from "./scene-viewer";

/**
 * Google's <model-viewer> web component renders the model and runs the WebXR (immersive-ar) session.
 * It is only fetched when a WebXR viewer is prepared, so pages that never use Android WebXR AR never load it.
 */
const MODEL_VIEWER_SRC: string = "https://cdn.jsdelivr.net/npm/@google/model-viewer@4.4.0/dist/model-viewer.min.js";

const ROOT_ID: string = "plattar-webxr-viewer";
const STYLE_ID: string = "plattar-webxr-viewer-style";

// how many prepared models stay loaded in the page (each one holds a parsed model in memory)
const MAX_PREPARED: number = 2;

// how long a tap waits for a model that is still downloading before asking for a second tap
const LOAD_WAIT_MS: number = 20000;

// how long after activateAR() the session gets to start before we offer a "tap to view in AR" button
const SESSION_START_GRACE_MS: number = 2500;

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

    private static _supported: boolean | null = null;
    private static _supportCheck: Promise<boolean> | null = null;
    private static _library: Promise<boolean> | null = null;
    private static readonly _prepared: Map<string, PreparedModel> = new Map();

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
    public override prepare(): void {
        WebXRViewer.checkSupport().then((supported: boolean) => {
            if (supported && this.modelUrl) {
                this._prepareModel(this.modelUrl);
            }
        });
    }

    public start(): void {
        if (!this.modelUrl) {
            throw new Error("WebXRViewer.start() - model url not set, use WebXRViewer.modelUrl");
        }

        // known unsupported, use Scene Viewer as before
        if (WebXRViewer._supported === false) {
            this._startSceneViewer();
            return;
        }

        // support check still running (start() called without prepare(), or very quickly after it)
        if (WebXRViewer._supported === null) {
            WebXRViewer.checkSupport().then((supported: boolean) => {
                if (supported) {
                    this._startWebXR();
                }
                else {
                    this._startSceneViewer();
                }
            });

            return;
        }

        this._startWebXR();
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
        element.setAttribute("xr-environment", "");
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

            const actionURL: string = this.composedActionURL;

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

        // keep only the most recent prepared models in the page
        while (WebXRViewer._prepared.size > MAX_PREPARED) {
            const oldestKey: string = WebXRViewer._prepared.keys().next().value as string;
            const oldest: PreparedModel | undefined = WebXRViewer._prepared.get(oldestKey);

            WebXRViewer._prepared.delete(oldestKey);

            if (oldest && oldest.element.parentNode) {
                oldest.element.parentNode.removeChild(oldest.element);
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

            if (status === "session-started") {
                this._sessionStarted = true;
                WebXRViewer._setOverlay(root, "hidden");
                prepared.element.setAttribute("autoplay", "");

                try { prepared.element.play(); } catch (_err) { /* model has no animation */ }

                return;
            }

            if (status === "not-presenting" && this._sessionStarted) {
                // back from AR, return to the page as it was
                cleanup();
                return;
            }

            if (status === "failed") {
                if (this._sessionStarted) {
                    cleanup();
                }
                else {
                    WebXRViewer._setOverlay(root, "tap");
                }
            }
        };

        const cleanup = () => {
            prepared.element.removeEventListener("ar-status", onStatus);
            prepared.element.removeAttribute("autoplay");

            try { prepared.element.pause(); } catch (_err) { /* model has no animation */ }

            WebXRViewer._hide(root);
        };

        prepared.element.addEventListener("ar-status", onStatus);

        // overlay buttons: cancel goes back to the page, the second tap starts AR inside its own gesture
        const cancel: HTMLElement | null = root.querySelector(".plattar-webxr-cancel");
        const retry: HTMLElement | null = root.querySelector(".plattar-webxr-tap");

        if (cancel) {
            cancel.onclick = () => cleanup();
        }

        if (retry) {
            retry.onclick = () => {
                WebXRViewer._setOverlay(root, "loading");
                this._activate(prepared, root);
            };
        }

        if (prepared.isLoaded) {
            // still inside the tap, open AR straight away
            this._activate(prepared, root);
            return;
        }

        // the model is still downloading, show the loader and open AR as soon as it's ready
        WebXRViewer._setOverlay(root, "loading");

        const timeout: Promise<boolean> = new Promise<boolean>((accept) => setTimeout(() => accept(false), LOAD_WAIT_MS));

        Promise.race([prepared.loaded, timeout]).then((ok: boolean) => {
            if (!WebXRViewer._isShowing(root)) {
                return;
            }

            if (!ok) {
                if (prepared.isLoaded) {
                    WebXRViewer._setOverlay(root, "tap");
                    return;
                }

                // model-viewer or the model failed to load, use Scene Viewer as before
                cleanup();
                this._startSceneViewer();
                return;
            }

            this._activate(prepared, root);
        });
    }

    private _activate(prepared: PreparedModel, root: HTMLElement): void {
        try {
            const result: any = prepared.element.activateAR();

            if (result && typeof result.catch === "function") {
                result.catch(() => WebXRViewer._setOverlay(root, "tap"));
            }
        }
        catch (_err) {
            WebXRViewer._setOverlay(root, "tap");
            return;
        }

        // if Chrome didn't start the session (e.g. the tap expired while the model downloaded), ask for a tap
        setTimeout(() => {
            if (!this._sessionStarted && WebXRViewer._isShowing(root)) {
                WebXRViewer._setOverlay(root, "tap");
            }
        }, SESSION_START_GRACE_MS);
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
            '</div>';

        document.body.appendChild(root);

        return root;
    }

    private static _show(root: HTMLElement, element: any): void {
        root.classList.add("plattar-webxr-active");
        root.setAttribute("aria-hidden", "false");

        root.querySelectorAll(".plattar-webxr-model").forEach((node: Element) => {
            node.classList.toggle("plattar-webxr-current", node === element);
        });
    }

    private static _hide(root: HTMLElement): void {
        root.classList.remove("plattar-webxr-active");
        root.setAttribute("aria-hidden", "true");
        WebXRViewer._setOverlay(root, "hidden");
    }

    private static _isShowing(root: HTMLElement): boolean {
        return root.classList.contains("plattar-webxr-active");
    }

    private static _setOverlay(root: HTMLElement, state: "hidden" | "loading" | "tap"): void {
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
#${ROOT_ID}.plattar-webxr-active .plattar-webxr-model.plattar-webxr-current { visibility: visible; }
#${ROOT_ID} .plattar-webxr-overlay { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; flex-direction: column; gap: 20px; background: rgba(0, 0, 0, 0.72); color: #fff; font: 500 16px/1.4 Roboto, "Segoe UI", system-ui, sans-serif; }
#${ROOT_ID} .plattar-webxr-overlay[data-state="loading"], #${ROOT_ID} .plattar-webxr-overlay[data-state="tap"] { display: flex; }
#${ROOT_ID} .plattar-webxr-loading { display: none; flex-direction: column; align-items: center; gap: 14px; }
#${ROOT_ID} .plattar-webxr-overlay[data-state="loading"] .plattar-webxr-loading { display: flex; }
#${ROOT_ID} .plattar-webxr-tap { display: none; padding: 14px 28px; border: 0; border-radius: 24px; background: #fff; color: #202124; font: inherit; font-weight: 600; }
#${ROOT_ID} .plattar-webxr-overlay[data-state="tap"] .plattar-webxr-tap { display: block; }
#${ROOT_ID} .plattar-webxr-spinner { width: 40px; height: 40px; border-radius: 50%; border: 4px solid rgba(255, 255, 255, 0.3); border-top-color: #fff; animation: plattar-webxr-spin 0.9s linear infinite; }
@keyframes plattar-webxr-spin { to { transform: rotate(360deg); } }
#${ROOT_ID} .plattar-webxr-cancel, .plattar-webxr-exit { position: absolute; top: 16px; left: 16px; width: 44px; height: 44px; display: flex; align-items: center; justify-content: center; padding: 0; border: 0; border-radius: 50%; background: #fff; color: #202124; box-shadow: 0 2px 6px rgba(0, 0, 0, 0.3); }
.plattar-webxr-banner { position: absolute; left: 12px; right: 12px; bottom: 16px; display: flex; align-items: center; gap: 12px; padding: 12px 12px 12px 16px; border-radius: 12px; background: #fff; color: #202124; font: 400 14px/1.35 Roboto, "Segoe UI", system-ui, sans-serif; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3); }
.plattar-webxr-banner-text { flex: 1; min-width: 0; }
.plattar-webxr-banner-title { font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.plattar-webxr-banner-subtitle { color: #5f6368; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.plattar-webxr-banner-button { flex: none; padding: 10px 18px; border: 0; border-radius: 20px; background: #1a73e8; color: #fff; font: inherit; font-weight: 600; }
`;
