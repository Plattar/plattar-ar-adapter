import { Util } from "../util/util";
import SceneViewer from "./scene-viewer";
import WebXRViewer from "./webxr-viewer";

/**
 * Which viewer opens Android AR.
 *
 * - "project" (default): follows the CMS. WebXR for projects that have WebXR AR switched on (project settings,
 *   stored as custom_json.webxr_ar on the project), Scene Viewer for every other project. Content without a
 *   project (RawAR) uses Scene Viewer.
 * - "scene-viewer": always Google's Scene Viewer app, whatever the CMS says.
 * - "webxr": always AR inside Chrome through WebXR (see WebXRViewer), whatever the CMS says.
 *
 * Browsers without WebXR AR use Scene Viewer in every mode.
 */
export type AndroidARMode = "scene-viewer" | "webxr" | "project";

const URL_OVERRIDE: string = "plattar_ar_viewer";

// the CMS project setting (project custom_json key) that switches a project to WebXR in "project" mode
const PROJECT_SETTING: string = "webxr_ar";

export class AndroidAR {
    /**
     * The viewer for Android AR on this page. The default follows the CMS project setting, so every integration
     * (client sites included) honours it without extra code. A page can still force one viewer at startup.
     */
    public static mode: AndroidARMode = "project";

    /**
     * The page "Open AR in a new tab" opens when WebXR can't start inside an iframe (see WebXRViewer.newTabUrl).
     * null uses the iframe's own page.
     */
    public static set newTabUrl(url: string | null) {
        WebXRViewer.newTabUrl = url;
    }

    public static get newTabUrl(): string | null {
        return WebXRViewer.newTabUrl;
    }

    /**
     * True when the project (application) has WebXR AR switched on in the CMS
     */
    public static isEnabledForProject(project: any): boolean {
        try {
            let customJSON: any = project && project.attributes ? project.attributes.custom_json : null;

            if (typeof customJSON === "string") {
                customJSON = JSON.parse(customJSON);
            }

            return Boolean(customJSON) && customJSON[PROJECT_SETTING] === true;
        }
        catch (_err) {
            return false;
        }
    }

    /**
     * The viewer to use: the page's ?plattar_ar_viewer=webxr|scene-viewer parameter when present (testing, Plattar
     * pages only, see Util.isPlattarPage),
     * otherwise AndroidAR.mode ("project" mode decides per project, see isEnabledForProject).
     */
    public static resolveMode(project: any = null): "scene-viewer" | "webxr" {
        // testing switch, only honoured on Plattar's own pages: on a client site a crafted link must not be able
        // to switch the page's AR viewer
        if (Util.isPlattarPage()) {
            try {
                const value: string | null = new URLSearchParams(location.search).get(URL_OVERRIDE);

                if (value === "webxr" || value === "scene-viewer") {
                    return value;
                }
            }
            catch (_err) {
                // ignore malformed locations
            }
        }

        if (AndroidAR.mode === "project") {
            return AndroidAR.isEnabledForProject(project) ? "webxr" : "scene-viewer";
        }

        return AndroidAR.mode;
    }

    /**
     * Creates the Android AR viewer for the current mode
     *
     * @param project - the project (application) the AR content belongs to, used by "project" mode
     */
    public static createViewer(project: any = null): SceneViewer | WebXRViewer {
        return AndroidAR.resolveMode(project) === "webxr" ? new WebXRViewer() : new SceneViewer();
    }
}
