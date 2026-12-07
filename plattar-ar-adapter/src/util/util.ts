import { Server } from "@plattar/plattar-api";

/**
 * Static Utility Functions
 */
export class Util {
    private static readonly _cache: Map<string, any> = new Map();

    public static isValidServerLocation(server: string | null | undefined): boolean {
        if (!server) {
            return false;
        }

        switch (server.toLowerCase()) {
            case "staging.plattar.space":
            case "cdn-staging.plattar.space":
            case "staging":
            case "app.plattar.com":
            case "cdn.plattar.com":
            case "prod":
            case "production":
            case "review.plattar.com":
            case "review":
            case "qa":
            case "dev":
            case "developer":
            case "development":
            case "local":
            case "localhost":
                return true;
        }

        return false;
    }

    public static canAugment(): boolean {
        if (Util._cache.has('canAugment')) return Util._cache.get('canAugment');
        const result = Util.canQuicklook() || Util.canSceneViewer();
        Util._cache.set('canAugment', result);
        return result;
    }

    public static canQuicklook(): boolean {
        if (Util._cache.has('canQuicklook')) return Util._cache.get('canQuicklook');
        let result = false;
        if (Util.isIOS()) {
            const isWKWebView: boolean = Boolean((window && <any>window).webkit && (<any>window).webkit.messageHandlers);
            if (isWKWebView) {
                result = Boolean(/CriOS\/|EdgiOS\/|FxiOS\/|GSA\/|DuckDuckGo\//.test(navigator.userAgent));
            } else {
                const tempAnchor: HTMLAnchorElement = document.createElement("a");
                result = Boolean(tempAnchor.relList && tempAnchor.relList.supports && tempAnchor.relList.supports("ar"));
            }
        }
        Util._cache.set('canQuicklook', result);
        return result;
    }

    public static canSceneViewer(): boolean {
        if (Util._cache.has('canSceneViewer')) return Util._cache.get('canSceneViewer');
        const result = Util.isAndroid() && !Util.isFirefox() && !Util.isOculus();
        Util._cache.set('canSceneViewer', result);
        return result;
    }

    public static canRealityViewer(): boolean {
        if (Util._cache.has('canRealityViewer')) return Util._cache.get('canRealityViewer');
        const result = Util.isIOS() && Util.getIOSVersion()[0] >= 13;
        Util._cache.set('canRealityViewer', result);
        return result;
    }

    public static isSafariOnIOS(): boolean {
        if (Util._cache.has('isSafariOnIOS')) return Util._cache.get('isSafariOnIOS');
        const result = Util.isIOS() && Util.isSafari();
        Util._cache.set('isSafariOnIOS', result);
        return result;
    }

    public static isChromeOnIOS(): boolean {
        if (Util._cache.has('isChromeOnIOS')) return Util._cache.get('isChromeOnIOS');
        const result = Util.isIOS() && /CriOS\//.test(navigator.userAgent);
        Util._cache.set('isChromeOnIOS', result);
        return result;
    }

    public static isIOS(): boolean {
        if (Util._cache.has('isIOS')) return Util._cache.get('isIOS');
        const result = (/iPad|iPhone|iPod/.test(navigator.userAgent) && !(self as any).MSStream) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
        Util._cache.set('isIOS', result);
        return result;
    }

    public static isAndroid(): boolean {
        if (Util._cache.has('isAndroid')) return Util._cache.get('isAndroid');
        const result = /android/i.test(navigator.userAgent);
        Util._cache.set('isAndroid', result);
        return result;
    }

    public static isFirefox(): boolean {
        if (Util._cache.has('isFirefox')) return Util._cache.get('isFirefox');
        const result = /firefox/i.test(navigator.userAgent);
        Util._cache.set('isFirefox', result);
        return result;
    }

    public static isOculus(): boolean {
        if (Util._cache.has('isOculus')) return Util._cache.get('isOculus');
        const result = /OculusBrowser/.test(navigator.userAgent);
        Util._cache.set('isOculus', result);
        return result;
    }

    public static isSafari(): boolean {
        if (Util._cache.has('isSafari')) return Util._cache.get('isSafari');
        const result = Util.isIOS() && /Safari\//.test(navigator.userAgent);
        Util._cache.set('isSafari', result);
        return result;
    }

    public static getIOSVersion(): number[] {
        if (Util._cache.has('getIOSVersion')) return Util._cache.get('getIOSVersion');
        let result: number[] = [-1, -1, -1];
        if (/iP(hone|od|ad)/.test(navigator.platform)) {
            const v: RegExpMatchArray | null = (navigator.appVersion).match(/OS (\d+)_(\d+)_?(\d+)?/);
            if (v !== null) {
                result = [parseInt(v[1], 10), parseInt(v[2], 10), parseInt(v[3], 10)];
            }
        } else if (/Mac/.test(navigator.platform)) {
            const v: RegExpMatchArray | null = (navigator.appVersion).match(/Version\/(\d+)\.(\d+)\.?(\d+)?/);
            if (v !== null) {
                result = [parseInt(v[1], 10), parseInt(v[2], 10), parseInt(v[3], 10)];
            }
        }
        Util._cache.set('getIOSVersion', result);
        return result;
    }

    public static getChromeVersion(): number {
        if (Util._cache.has('getChromeVersion')) return Util._cache.get('getChromeVersion');
        const raw: RegExpMatchArray | null = navigator.userAgent.match(/Chrom(e|ium)\/([0-9]+)\./);
        const result = raw !== null ? parseInt(raw[2], 10) : 1;
        Util._cache.set('getChromeVersion', result);
        return result;
    }

    /**
     * Origin (https://host) of the Plattar renderer that QR codes and links should open.
     *
     * On a Plattar renderer page (production, staging, review) it's that same renderer, so a QR code shown on
     * renderer-staging opens renderer-staging. Staging and review renderers read production data, so the data
     * server alone can't tell them apart. Elsewhere (client sites) it follows the data server as before.
     */
    public static rendererOrigin(): string {
        const env: PlattarEnvironment | null = Util._plattarEnvironment(RENDERER_HOSTS);

        // staging / review renderer pages: their own environment. Production pages and client sites follow the
        // data server exactly as before (so ?server=staging|review on the production renderer still works)
        if (env && env !== "production") {
            return `https://${RENDERER_HOSTS[env]}`;
        }

        return `https://${RENDERER_HOSTS[Util._serverEnvironment()]}`;
    }

    /**
     * Origin (https://host) of the Plattar configurator app that QR codes and links should open.
     *
     * On a Plattar configurator or renderer page it's the matching environment (renderer-staging opens
     * configurator-staging, and so on). Elsewhere (client sites) it follows the data server as before.
     */
    public static configuratorOrigin(): string {
        const env: PlattarEnvironment | null = Util._plattarEnvironment(CONFIGURATOR_HOSTS) || Util._plattarEnvironment(RENDERER_HOSTS);

        // as rendererOrigin(): only staging / review pages pick their own environment
        if (env && env !== "production") {
            return `https://${CONFIGURATOR_HOSTS[env]}`;
        }

        return `https://${CONFIGURATOR_HOSTS[Util._serverEnvironment()]}`;
    }

    /**
     * True on Plattar's own pages (renderer / configurator hosts, staging aliases, local development), false on
     * client sites. Testing switches in the URL (e.g. ?plattar_ar_viewer=) only work on Plattar pages.
     */
    public static isPlattarPage(): boolean {
        let hostname: string = "";

        try {
            hostname = location.hostname.toLowerCase();
        }
        catch (_err) {
            return false;
        }

        if (hostname === "localhost" || hostname === "127.0.0.1" || hostname.endsWith(".plattar.space")) {
            return true;
        }

        const hosts: string[] = (<string[]>[]).concat(
            Object.keys(RENDERER_HOSTS).map((k: string) => (<any>RENDERER_HOSTS)[k]),
            Object.keys(CONFIGURATOR_HOSTS).map((k: string) => (<any>CONFIGURATOR_HOSTS)[k])
        );

        return hosts.indexOf(hostname) >= 0;
    }

    /**
     * The environment of the current page when it's served from one of the given Plattar hosts, otherwise null
     */
    private static _plattarEnvironment(hosts: Record<PlattarEnvironment, string>): PlattarEnvironment | null {
        let hostname: string = "";

        try {
            hostname = location.hostname.toLowerCase();
        }
        catch (_err) {
            return null;
        }

        for (const env of <PlattarEnvironment[]>Object.keys(hosts)) {
            if (hosts[env] === hostname) {
                return env;
            }
        }

        // legacy staging aliases
        if (hostname === "renderer.plattar.space" || hostname === "configurator.plattar.space") {
            return "staging";
        }

        return null;
    }

    private static _serverEnvironment(): PlattarEnvironment {
        const type: string = Server.location().type;

        return type === "review" || type === "staging" ? type : "production";
    }
}

type PlattarEnvironment = "production" | "staging" | "review";

const RENDERER_HOSTS: Record<PlattarEnvironment, string> = {
    production: "renderer.plattar.com",
    staging: "renderer-staging.plattar.com",
    review: "renderer-review.plattar.com"
};

const CONFIGURATOR_HOSTS: Record<PlattarEnvironment, string> = {
    production: "configurator.plattar.com",
    staging: "configurator-staging.plattar.com",
    review: "configurator-review.plattar.com"
};