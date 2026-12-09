/**
 * SUP-40 / PLAT-713 device diagnostics, only with ?plattar_ar_debug=1 on the page that runs the AR session.
 *
 * Chrome on Android can kill the page as a WebXR AR session closes ("Aw, Snap!"), which wipes the console. This
 * writes each step of the AR session (and memory readings) to localStorage as it happens, then keeps writing a
 * heartbeat for a few seconds after AR closes. When the page loads again, the previous log is shown in a small
 * panel, so the last line says when the page died.
 */
import { Util } from "../util/util";

const STORAGE_KEY: string = "plattar_webxr_debug_log";
const PANEL_ID: string = "plattar-webxr-debug-log";
const MAX_LINES: number = 80;
const HEARTBEAT_MS: number = 250;
const HEARTBEAT_FOR_MS: number = 10000;

let startedAt: number = 0;
let heartbeat: number = 0;

export function isDebugLogOn(): boolean {
    try {
        return Util.isPlattarPage() && new URLSearchParams(window.location.search).get("plattar_ar_debug") === "1";
    }
    catch (_err) {
        return false;
    }
}

function memory(): string {
    const parts: string[] = [];

    try {
        const perf: any = (<any>performance).memory;

        if (perf && perf.usedJSHeapSize) {
            parts.push("heap " + Math.round(perf.usedJSHeapSize / 1048576) + "/" + Math.round(perf.jsHeapSizeLimit / 1048576) + " MB");
        }

        const device: any = (<any>navigator).deviceMemory;

        if (device) {
            parts.push("device " + device + " GB");
        }
    }
    catch (_err) {
        // not available in this browser
    }

    return parts.join(", ");
}

function read(): string[] {
    try {
        const raw: string | null = window.localStorage.getItem(STORAGE_KEY);
        const lines: any = raw ? JSON.parse(raw) : [];

        return Array.isArray(lines) ? lines : [];
    }
    catch (_err) {
        return [];
    }
}

function write(lines: string[]): void {
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(lines.slice(-MAX_LINES)));
    }
    catch (_err) {
        // storage blocked or full
    }
}

/**
 * Adds a step to the log (synchronously, so it survives the page being killed right after)
 */
export function debugLog(step: string): void {
    if (!isDebugLogOn()) {
        return;
    }

    const seconds: string = startedAt ? ((performance.now() - startedAt) / 1000).toFixed(2) + "s" : "-";
    const lines: string[] = read();

    lines.push(seconds + " " + step + (memory() ? " | " + memory() : ""));
    write(lines);
}

/**
 * A new AR attempt: clears the previous log
 */
export function debugLogStart(step: string): void {
    if (!isDebugLogOn()) {
        return;
    }

    stopHeartbeat();
    startedAt = performance.now();
    write([new Date().toISOString() + " " + navigator.userAgent.replace(/^Mozilla\/5\.0 /, "")]);
    debugLog(step);
}

/**
 * Keeps logging for a few seconds after AR closes: the last heartbeat shows how long the page survived
 */
export function debugLogHeartbeat(): void {
    if (!isDebugLogOn()) {
        return;
    }

    stopHeartbeat();

    const until: number = performance.now() + HEARTBEAT_FOR_MS;

    heartbeat = window.setInterval(() => {
        if (performance.now() > until) {
            debugLog("still alive, heartbeat stopped");
            stopHeartbeat();
            return;
        }

        debugLog("alive");
    }, HEARTBEAT_MS);
}

function stopHeartbeat(): void {
    if (heartbeat) {
        window.clearInterval(heartbeat);
        heartbeat = 0;
    }
}

/**
 * Shows the previous page's log (if any) in a small panel, so a log from a killed page can be read after reloading
 */
export function showPreviousDebugLog(): void {
    if (!isDebugLogOn() || typeof document === "undefined") {
        return;
    }

    const lines: string[] = read();

    if (lines.length === 0) {
        return;
    }

    const show = (): void => {
        if (document.getElementById(PANEL_ID) || !document.body) {
            return;
        }

        const panel: HTMLElement = document.createElement("div");
        panel.id = PANEL_ID;
        panel.setAttribute("style", "position:fixed;left:8px;right:8px;bottom:8px;max-height:45vh;overflow:auto;z-index:2147483647;" +
            "background:rgba(0,0,0,0.85);color:#fff;font:11px/1.35 monospace;padding:8px 8px 8px 8px;border-radius:8px;white-space:pre-wrap;");

        const close: HTMLButtonElement = document.createElement("button");
        close.textContent = "Close";
        close.setAttribute("style", "float:right;margin:0 0 6px 6px;padding:4px 10px;border:0;border-radius:12px;background:#fff;color:#000;font:600 12px sans-serif;");
        close.onclick = () => panel.remove();

        const title: HTMLElement = document.createElement("div");
        title.textContent = "Last AR session log (plattar_ar_debug)";
        title.setAttribute("style", "font-weight:700;margin-bottom:6px;");

        const body: HTMLElement = document.createElement("div");
        body.textContent = lines.join("\n");

        panel.appendChild(close);
        panel.appendChild(title);
        panel.appendChild(body);
        document.body.appendChild(panel);
    };

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", show, { once: true });
    }
    else {
        show();
    }
}
