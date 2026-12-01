import SceneViewer from "./scene-viewer";
import WebXRViewer from "./webxr-viewer";

/**
 * Which viewer opens Android AR.
 *
 * - "scene-viewer" (default): Google's Scene Viewer app, as before.
 * - "webxr": AR inside Chrome through WebXR (see WebXRViewer). Browsers without WebXR AR fall back to Scene Viewer.
 */
export type AndroidARMode = "scene-viewer" | "webxr";

const URL_OVERRIDE: string = "plattar_ar_viewer";

export class AndroidAR {
    /**
     * The default viewer for Android AR on this page. A host page (e.g. the renderer) sets this once at startup.
     */
    public static mode: AndroidARMode = "scene-viewer";

    /**
     * The mode in use: the page's ?plattar_ar_viewer=webxr|scene-viewer parameter when present (for testing),
     * otherwise AndroidAR.mode.
     */
    public static resolveMode(): AndroidARMode {
        try {
            const value: string | null = new URLSearchParams(location.search).get(URL_OVERRIDE);

            if (value === "webxr" || value === "scene-viewer") {
                return value;
            }
        }
        catch (_err) {
            // ignore malformed locations
        }

        return AndroidAR.mode;
    }

    /**
     * Creates the Android AR viewer for the current mode
     */
    public static createViewer(): SceneViewer | WebXRViewer {
        return AndroidAR.resolveMode() === "webxr" ? new WebXRViewer() : new SceneViewer();
    }
}
