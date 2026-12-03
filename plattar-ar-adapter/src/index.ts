export * as PlattarWeb from "@plattar/plattar-web";
export * as PlattarQRCode from "@plattar/plattar-qrcode";

export * as version from "./version";
export { LauncherAR } from "./ar/launcher-ar";
export { LauncherAROptions } from "./ar/launcher-ar";
export { ProductAR } from "./ar/product-ar";
export { SceneProductAR } from "./ar/scene-product-ar";
export { SceneAR } from "./ar/scene-ar";
export { ModelAR } from "./ar/model-ar";
export { RawAR } from "./ar/raw-ar";
export { Util } from "./util/util";
export { AndroidAR, AndroidARMode } from "./viewers/android-viewer";
export { installWebXRHost } from "./viewers/webxr-host";
export { ConfiguratorState } from "./util/configurator-state";
export {
    ConfiguratorConnection,
    ConfiguratorConnectionOptions,
    ConfiguratorReport,
    ConfiguratorSelection,
    ConfiguratorSummary,
    ConfiguratorSummaryItem,
    QuoteSubmission,
    QuoteHandler,
    QuoteHandlerResult
} from "./configurator/configurator-connection";

import PlattarEmbed from "./embed/plattar-embed";
import { allowWebXRInEmbeds } from "./embed/webxr-permission";
import { installWebXRHost } from "./viewers/webxr-host";
import version from "./version";

if (customElements) {
    if (customElements.get("plattar-embed") === undefined) {
        customElements.define("plattar-embed", PlattarEmbed);
    }

    // the renderer iframes need the WebXR permission for Android AR in Chrome
    allowWebXRInEmbeds();

    // run WebXR AR for embedded renderer frames on this page, full page (AR inside an iframe crashes Chrome on close)
    installWebXRHost();
}

console.log("using @plattar/plattar-ar-adapter v" + version);