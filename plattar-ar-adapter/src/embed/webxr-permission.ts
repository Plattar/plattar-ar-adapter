/**
 * SUP-40 / PLAT-713: Android AR can open inside Chrome through WebXR (see WebXRViewer). <plattar-embed> shows the
 * renderer in a cross-origin iframe created by plattar-web, and an iframe only gets WebXR when its `allow` list
 * includes "xr-spatial-tracking". plattar-web's configurator, product, launcher and gallery elements only allow
 * "autoplay", so inside them WebXR reported "unsupported" and AR fell back to Scene Viewer.
 *
 * plattar-web builds the iframe's `allow` list from the element's `permissions` getter when it creates the iframe,
 * so this adds "xr-spatial-tracking" to that getter. Granting the permission changes nothing on its own: the
 * renderer decides which AR viewer to use.
 */
const XR_PERMISSION: string = "xr-spatial-tracking";

// plattar-web elements <plattar-embed> creates that can open AR
const ELEMENTS: ReadonlyArray<string> = [
    "plattar-configurator",
    "plattar-product",
    "plattar-launcher",
    "plattar-gallery",
];

let applied: boolean = false;

export function allowWebXRInEmbeds(): void {
    if (applied || typeof customElements === "undefined") {
        return;
    }

    applied = true;

    ELEMENTS.forEach((name: string) => {
        const element: CustomElementConstructor | undefined = customElements.get(name);

        if (!element) {
            return;
        }

        try {
            const original: PropertyDescriptor | undefined = Object.getOwnPropertyDescriptor(element.prototype, "permissions");
            const getBase: (() => any) | undefined = original ? original.get : undefined;

            Object.defineProperty(element.prototype, "permissions", {
                configurable: true,
                get: function (this: HTMLElement): string[] {
                    const base: any = getBase ? getBase.call(this) : [];
                    const list: string[] = Array.isArray(base) ? base.slice() : [];

                    if (!list.some((permission: string) => permission.split(" ")[0] === XR_PERMISSION)) {
                        list.push(XR_PERMISSION);
                    }

                    return list;
                }
            });
        }
        catch (_err) {
            // leave the element as it was: AR then uses Scene Viewer as before
        }
    });
}
