import { ARBanner } from "../viewers/ar-viewer";

export interface LauncherAROptions {
    anchor: "horizontal" | "vertical" | "vto" | "horizontal_vertical";
    banner: ARBanner | null;
    /**
     * Optional audio track for Android AR (Scene Viewer or WebXR), looped with the model's first animation
     */
    audioUrl: string | null;
}

export abstract class LauncherAR {
    private readonly _opt: LauncherAROptions;

    constructor() {
        this._opt = {
            anchor: "horizontal_vertical",
            banner: null,
            audioUrl: null
        }
    }

    public abstract init(): Promise<LauncherAR>;
    public abstract start(): void;

    public abstract canQuicklook(): boolean;
    public abstract canRealityViewer(): boolean;
    public abstract canSceneViewer(): boolean;

    /**
     * Initialise and launch with a single function call. this is mostly for convenience.
     * Use .init() and .start() separately for fine-grained control.
     *
     * An already initialised launcher starts straight away: re-running init() after a tap (network requests and
     * model composition) could take long enough that Android no longer counts the tap, and Scene Viewer / WebXR
     * only open straight after a tap.
     */
    public async launch(): Promise<void> {
        if (this.isInitialised()) {
            return this.start();
        }

        const value: LauncherAR = await this.init();

        return value.start();
    }

    /**
     * True once init() has set up the AR viewer, so start() can run straight away
     */
    protected isInitialised(): boolean {
        return false;
    }

    /**
     * AR Options used for launching AR
     */
    public get options(): LauncherAROptions {
        return this._opt;
    }
}