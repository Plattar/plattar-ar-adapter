import { debugLog } from "./webxr-debug-log";
import WebXRViewer, { HOST_CAPABLE, HOST_PREPARE, HOST_PREPARED, HOST_PRESENTING, HOST_PROBE, HOST_START, PRESENTING_EVENT } from "./webxr-viewer";

/**
 * SUP-40 / PLAT-713: WebXR AR started inside an iframe crashes Chrome on Android ("Aw, Snap!") when the AR session
 * closes, while the same AR on a full page closes cleanly. A page that embeds the renderer (e.g. the configurator
 * app) calls installWebXRHost() so the renderer can hand its WebXR AR session to this page: the renderer still
 * decides when AR opens and with which model, this page runs the session full page.
 *
 * Messages (renderer frame -> host): plattar-webxr-host-probe, plattar-webxr-prepare, plattar-webxr-start
 * Messages (host -> renderer frame): plattar-webxr-host-capable, plattar-webxr-prepared, plattar-webxr-presenting
 *
 * Chrome counts a tap inside an iframe for the pages above it too, so AR can still open straight from the tap.
 */
let installed: boolean = false;

/**
 * Only Plattar renderer frames may open AR on this page
 */
function isTrustedOrigin(origin: string): boolean {
    try {
        const host: string = new URL(origin).hostname;

        return host === "localhost" || host === "127.0.0.1" || /(^|\.)plattar\.(com|space)$/.test(host);
    }
    catch (_err) {
        return false;
    }
}

export function installWebXRHost(): void {
    if (installed || typeof window === "undefined") {
        return;
    }

    installed = true;

    // the frame whose AR session is showing, told when AR shows / closes so it can pause its 3D view meanwhile
    let presenter: { source: Window; origin: string } | null = null;

    window.addEventListener(PRESENTING_EVENT, (event: Event) => {
        const detail: any = (event as CustomEvent).detail;
        const presenting: boolean = Boolean(detail && detail.presenting);

        if (presenter) {
            try {
                presenter.source.postMessage({ type: HOST_PRESENTING, presenting: presenting }, presenter.origin);
            }
            catch (_err) {
                // frame gone
            }
        }
    });

    window.addEventListener("message", (event: MessageEvent) => {
        const data: any = event.data;

        if (!data || typeof data.type !== "string" || !isTrustedOrigin(event.origin)) {
            return;
        }

        const source: Window | null = event.source as Window | null;

        if (!source) {
            return;
        }

        if (data.type === HOST_PROBE) {
            source.postMessage({ type: HOST_CAPABLE }, event.origin);
            return;
        }

        if ((data.type !== HOST_PREPARE && data.type !== HOST_START) || typeof data.modelUrl !== "string") {
            return;
        }

        const viewer: WebXRViewer = new WebXRViewer();

        viewer.modelUrl = data.modelUrl;
        viewer.banner = data.banner || null;
        viewer.isVertical = Boolean(data.isVertical);
        viewer.actionUrl = typeof data.actionUrl === "string" ? data.actionUrl : null;

        if (data.type === HOST_PREPARE) {
            viewer.prepare().then(() => {
                try {
                    source.postMessage({ type: HOST_PREPARED, id: data.id, modelUrl: data.modelUrl }, event.origin);
                }
                catch (_err) {
                    // frame gone
                }
            });

            return;
        }

        presenter = { source: source, origin: event.origin };
        viewer.start();
        debugLog("host: AR started for the renderer frame");
    });
}
