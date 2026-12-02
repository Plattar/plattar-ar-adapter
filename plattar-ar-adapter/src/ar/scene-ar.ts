import { Analytics } from "@plattar/plattar-analytics";
import { Product, Project, Scene, SceneModel, SceneProduct, Server } from "@plattar/plattar-api";
import { Util } from "../util/util";
import { ARViewer } from "../viewers/ar-viewer";
import QuicklookViewer from "../viewers/quicklook-viewer";
import { AndroidAR } from "../viewers/android-viewer";
import { LauncherAR } from "./launcher-ar";
import version from "../version";

export interface SceneVariationSelection {
    readonly sceneProductID?: string;
    readonly productID?: string;
    readonly variationID?: string;
}

export interface SceneAROptions {
    readonly sceneID: string;
    readonly variationSelection: SceneVariationSelection;
    readonly useARBanner: boolean;
}

/**
 * Performs AR functionality related to Plattar Scenes
 */
export class SceneAR extends LauncherAR {

    // analytics instance
    private _analytics: Analytics | null = null;

    // scene and selected variation IDs
    private readonly _options: SceneAROptions;

    // this thing controls the actual AR view
    // this is setup via .init() function
    private _ar: ARViewer | null;

    constructor(options: SceneAROptions) {
        super();

        if (!options.sceneID) {
            throw new Error("SceneAR.constructor(sceneID) - sceneID must be defined");
        }

        this._options = options;
        this._ar = null;
    }

    public get sceneID(): string {
        return this._options.sceneID;
    }

    private _SetupAnalytics(scene: Scene): void {
        if (this._analytics !== null) return;

        let analytics: Analytics | null = null;

        // setup scene stuff (if any)
        if (scene) {
            analytics = new Analytics(scene.attributes.application_id);
            analytics.origin = <any>Server.location().type;

            this._analytics = analytics;

            analytics.data.push("type", "scene-ar");
            analytics.data.push("sdkVersion", version);
            analytics.data.push("sceneId", scene.id);
            analytics.data.push("sceneTitle", scene.attributes.title);

            const application: Project | undefined = scene.relationships.find(Project);

            // setup application stuff (if any)
            if (application) {
                analytics.data.push("applicationId", application.id);
                analytics.data.push("applicationTitle", application.attributes.title);

                if (this._options.useARBanner) {
                    this.options.banner = {
                        title: <any>application.attributes.title,
                        subtitle: scene.attributes.title,
                        button: 'Visit'
                    }
                }
            }
        }
    }

    /**
     * Composes a Scene into an AR Model (remote operation) that can be used to launch
     * an AR File
     */
    private async _ComposeScene(scene: Scene, output: "glb" | "usdz" | "vto"): Promise<string> {
        const sceneProducts: SceneProduct[] = scene.relationships.filter(SceneProduct);
        const sceneModels: SceneModel[] = scene.relationships.filter(SceneModel);

        // nothing to do if no AR components can be found
        if ((sceneProducts.length + sceneModels.length) <= 0) {
            throw new Error("SceneAR.ComposeScene() - cannot proceed as scene does not contain AR components");
        }

        const url: string = `${Server.location().type === 'staging' ? 'https://converter.plattar.space' : 'https://converter.plattar.com'}/v3/converter/config-to-model`;

        const payload = {
            data: {
                attributes: {
                    quality: 100,
                    output: output,
                    maps: new Array<any>()
                }
            }
        }

        let totalARObjectCount: number = 0;

        // add our scene products
        sceneProducts.forEach((sceneProduct: SceneProduct) => {
            const product: Product | undefined = sceneProduct.relationships.find(Product);
            const selection: SceneVariationSelection = this._options.variationSelection;

            // we have a specific product selection
            if (sceneProduct.attributes.include_in_augment) {
                // check if this product is the one we want (from selection optionally)
                if (product && (product.id === selection.productID) && selection.variationID) {
                    payload.data.attributes.maps.push({
                        sceneproduct: sceneProduct.id,
                        productvariation: selection.variationID
                    });

                    totalARObjectCount++;
                }
                else if (product) {
                    // check if this scene-product is the one we want (from selection)
                    if ((sceneProduct.id === selection.sceneProductID) && selection.variationID) {
                        payload.data.attributes.maps.push({
                            sceneproduct: sceneProduct.id,
                            productvariation: selection.variationID
                        });

                        totalARObjectCount++;
                    }
                    else if (product.attributes.product_variation_id) {
                        payload.data.attributes.maps.push({
                            sceneproduct: sceneProduct.id,
                            productvariation: product.attributes.product_variation_id
                        });

                        totalARObjectCount++;
                    }
                }
            }
        });

        // add our scene models
        sceneModels.forEach((sceneModel: SceneModel) => {
            if (sceneModel.attributes.include_in_augment) {
                payload.data.attributes.maps.push({
                    scenemodel: sceneModel.id
                });

                totalARObjectCount++;
            }
        });

        // ensure we have actually added AR objects
        if (totalARObjectCount <= 0) {
            throw new Error("SceneAR.ComposeScene() - cannot proceed as scene does not contain any enabled AR components");
        }

        try {
            const response = await fetch(url, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify(payload)
            });

            if (!response.ok) {
                throw new Error(`SceneAR.ComposeScene() - network response was not ok ${response.status}`);
            }

            const data = await response.json();

            return data.data.attributes.filename;
        }
        catch (error: any) {
            throw new Error(`SceneAR.ComposeScene() - there was a request error to ${url}, error was ${error.message}`);
        }
    }

    /**
     * Initialise the SceneAR instance. This returns a Promise that resolves
     * successfully if initialisation is successful, otherwise it will fail.
     * 
     * filure can occur for a number of reasons but it generally means that AR
     * cannot be performed.
     */
    public init(): Promise<LauncherAR> {
        return new Promise<LauncherAR>((accept, reject) => {
            if (!Util.canAugment()) {
                return reject(new Error("SceneAR.init() - cannot proceed as AR not available in context"));
            }

            const scene: Scene = new Scene(this.sceneID);
            scene.include(Project);
            scene.include(SceneProduct.include(Product));
            scene.include(SceneModel);

            scene.get().then((scene: Scene) => {
                this._SetupAnalytics(scene);

                const sceneOpt: any = scene.attributes.custom_json || {};

                // we need to define our AR module here
                // we are in Safari/Quicklook mode here
                if (Util.isSafari() || Util.isChromeOnIOS()) {
                    // we need to launch a VTO experience here
                    // VTO requires Reality Support
                    if (sceneOpt.anchor === "face") {
                        if (Util.canRealityViewer()) {
                            return this._ComposeScene(scene, "vto").then((modelUrl: string) => {
                                this._ar = new QuicklookViewer();
                                this._ar.modelUrl = modelUrl;
                                this._ar.banner = this.options.banner;

                                return accept(this);
                            }).catch(reject);
                        }
                        else {
                            return reject(new Error("SceneAR.init() - cannot proceed as VTO AR requires Reality Viewer support"));
                        }
                    }

                    // otherwise, load the USDZ stuff second if available
                    if (Util.canQuicklook()) {
                        return this._ComposeScene(scene, "usdz").then((modelUrl: string) => {
                            this._ar = new QuicklookViewer();
                            this._ar.modelUrl = modelUrl;
                            this._ar.banner = this.options.banner;

                            return accept(this);
                        }).catch(reject);
                    }

                    return reject(new Error("SceneAR.init() - cannot proceed as IOS device does not support AR Mode"));
                }

                // check android
                if (Util.canSceneViewer()) {
                    return this._ComposeScene(scene, "glb").then((modelUrl: string) => {
                        const arviewer = AndroidAR.createViewer(scene.relationships.find(Project));
                        arviewer.modelUrl = modelUrl;
                        arviewer.isVertical = this.options.anchor === "vertical" ? true : false;
                        arviewer.banner = this.options.banner;

                        if (sceneOpt.anchor === "vertical") {
                            arviewer.isVertical = true;
                        }

                        this._ar = arviewer;


                        // WebXR downloads its model before AR is reported ready, so the tap opens AR straight away (no-op for app viewers)

                        return arviewer.prepare().then(() => accept(this));
                    }).catch(reject);
                }

                // otherwise, we didn't have AR available - it should never really reach this stage as this should be caught
                // earlier in the process
                return reject(new Error("SceneAR.init() - could not initialise AR correctly, check values"));
            }).catch(reject);
        });
    }

    public start(): void {
        if (!this._ar) {
            throw new Error("SceneAR.start() - cannot proceed as AR instance is null");
        }

        const analytics: Analytics | null = this._analytics;

        if (analytics) {
            analytics.data.push("device", this._ar.device);
            analytics.data.push("eventCategory", this._ar.nodeType);
            analytics.data.push("eventAction", "Start Scene Augment");

            analytics.write();

            analytics.startRecordEngagement();
        }

        // this was initialised via the init() function
        this._ar.start();
    }

    protected override isInitialised(): boolean {

        return this._ar !== null;

    }


    public canQuicklook(): boolean {
        return this._ar && this._ar.nodeType === "Quick Look" ? true : false;
    }

    public canRealityViewer(): boolean {
        return this._ar && this._ar.nodeType === "Reality Viewer" ? true : false;
    }

    public canSceneViewer(): boolean {
        return this._ar && this._ar.nodeType === "Scene Viewer" ? true : false;
    }
}