/**
 * Stealth configuration for browser automation
 * Helps avoid bot detection on websites
 */

import { platform } from "node:os";

/**
 * Chrome launch arguments for stability
 * Note: Stealth is handled via init script (navigator spoofing, etc.)
 * Removed warning-causing flags: --no-sandbox, --disable-setuid-sandbox, --disable-blink-features
 */
export const STEALTH_CHROME_ARGS: string[] = [];

/**
 * Stealth viewport - 1920x1080 is the most common desktop resolution
 */
export const STEALTH_VIEWPORT = {
	width: 1920,
	height: 1080,
};

/**
 * Get platform-appropriate user agent
 */
export function getStealthUserAgent(): string {
	const systemPlatform = platform();
	const chromeVersion = "131.0.0.0";

	if (systemPlatform === "darwin") {
		return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
	} else if (systemPlatform === "win32") {
		return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
	} else {
		return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
	}
}

/**
 * Get platform-appropriate navigator.platform value
 */
export function getStealthPlatform(): string {
	const systemPlatform = platform();

	if (systemPlatform === "darwin") {
		return "MacIntel";
	} else if (systemPlatform === "win32") {
		return "Win32";
	} else {
		return "Linux x86_64";
	}
}

/**
 * Generate the anti-detection init script
 * This runs before any page script loads
 */
export function getStealthInitScript(): string {
	const platformValue = getStealthPlatform();

	return `
		// Spoof navigator properties
		Object.defineProperty(navigator, "hardwareConcurrency", { get: () => 8 });
		Object.defineProperty(navigator, "deviceMemory", { get: () => 8 });
		Object.defineProperty(navigator, "platform", { get: () => "${platformValue}" });
		Object.defineProperty(navigator, "maxTouchPoints", { get: () => 0 });

		// Spoof Chrome runtime (makes browser appear as real Chrome)
		window.chrome = {
			runtime: {},
			loadTimes: () => {},
			csi: () => {},
			app: {},
		};

		// Remove automation traces
		delete navigator.__proto__.webdriver;
		delete window.cdc_adoQpoasnfa76pfcZLmcfl_Array;
		delete window.cdc_adoQpoasnfa76pfcZLmcfl_Promise;
		delete window.cdc_adoQpoasnfa76pfcZLmcfl_Symbol;
	`;
}
