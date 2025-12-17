import { cpSync, existsSync, mkdirSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";

/**
 * Finds the local Chrome installation path based on the operating system
 * @returns The path to the Chrome executable, or undefined if not found
 */
export function findLocalChrome(): string | undefined {
	const systemPlatform = platform();
	const chromePaths: string[] = [];

	if (systemPlatform === "darwin") {
		// macOS paths
		chromePaths.push(
			"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			"/Applications/Chromium.app/Contents/MacOS/Chromium",
			`${process.env.HOME}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,
			`${process.env.HOME}/Applications/Chromium.app/Contents/MacOS/Chromium`,
		);
	} else if (systemPlatform === "win32") {
		// Windows paths
		chromePaths.push(
			"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
			"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
			`${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
			`${process.env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`,
			`${process.env["PROGRAMFILES(X86)"]}\\Google\\Chrome\\Application\\chrome.exe`,
			"C:\\Program Files\\Chromium\\Application\\chrome.exe",
			"C:\\Program Files (x86)\\Chromium\\Application\\chrome.exe",
		);
	} else {
		// Linux paths
		chromePaths.push(
			"/usr/bin/google-chrome",
			"/usr/bin/google-chrome-stable",
			"/usr/bin/chromium",
			"/usr/bin/chromium-browser",
			"/snap/bin/chromium",
			"/usr/local/bin/google-chrome",
			"/usr/local/bin/chromium",
			"/opt/google/chrome/chrome",
			"/opt/google/chrome/google-chrome",
		);
	}

	// Find the first existing Chrome installation
	for (const path of chromePaths) {
		if (path && existsSync(path)) {
			return path;
		}
	}

	return undefined;
}

/**
 * Gets the Chrome user data directory path based on the operating system
 * @returns The path to Chrome's user data directory, or undefined if not found
 */
export function getChromeUserDataDir(): string | undefined {
	const systemPlatform = platform();

	if (systemPlatform === "darwin") {
		return `${process.env.HOME}/Library/Application Support/Google/Chrome`;
	} else if (systemPlatform === "win32") {
		return `${process.env.LOCALAPPDATA}\\Google\\Chrome\\User Data`;
	} else {
		// Linux
		return `${process.env.HOME}/.config/google-chrome`;
	}
}

/**
 * Essential files/directories to copy from Chrome profile for session preservation.
 * This minimal set preserves logins and sessions without copying the entire profile (~10-50MB vs 500MB+).
 */
const ESSENTIAL_PROFILE_ITEMS = [
	// Core session/auth data
	"Cookies",
	"Cookies-journal",
	"Local Storage",
	"Session Storage",
	"IndexedDB",
	// Login and password data (for autofill)
	"Login Data",
	"Login Data-journal",
	// Extension cookies and storage (some sites use extension-based auth)
	"Extension Cookies",
	"Extension Cookies-journal",
	// Web data (form autofill, saved addresses)
	"Web Data",
	"Web Data-journal",
	// Preferences (contains some auth-related settings)
	"Preferences",
	"Secure Preferences",
];

/**
 * Prepares the Chrome profile by copying only essential session files to .chrome-profile directory.
 * This minimal copy preserves logins/sessions without the massive disk usage of a full profile copy.
 * @param pluginRoot The root directory of the plugin
 */
export function prepareChromeProfile(pluginRoot: string) {
	const sourceUserDataDir = getChromeUserDataDir();
	const tempUserDataDir = join(pluginRoot, ".chrome-profile");
	const destDefaultProfile = join(tempUserDataDir, "Default");

	// Only copy if the temp directory doesn't exist yet
	if (!existsSync(tempUserDataDir)) {
		const dim = "\x1b[2m";
		const reset = "\x1b[0m";

		console.log(
			`${dim}Copying essential Chrome session data to .chrome-profile/...${reset}`,
		);

		mkdirSync(destDefaultProfile, { recursive: true });

		if (!sourceUserDataDir) {
			console.log(`${dim}No Chrome user data directory found${reset}\n`);
			return;
		}
		const sourceDefaultProfile = join(sourceUserDataDir, "Default");

		if (existsSync(sourceDefaultProfile)) {
			let copiedCount = 0;

			for (const item of ESSENTIAL_PROFILE_ITEMS) {
				const sourcePath = join(sourceDefaultProfile, item);
				const destPath = join(destDefaultProfile, item);

				if (existsSync(sourcePath)) {
					try {
						cpSync(sourcePath, destPath, { recursive: true });
						copiedCount++;
					} catch (_err) {
						// Skip files that are locked or inaccessible (e.g., if Chrome is running)
						// The browser will still work, just without that particular data
					}
				}
			}

			console.log(`${dim}✓ Copied ${copiedCount} essential items${reset}\n`);
		} else {
			console.log(
				`${dim}No existing profile found, using fresh profile${reset}\n`,
			);
		}
	}
}

// Use CDP to take screenshot directly
export async function takeScreenshot(page: Page, pluginRoot: string) {
	const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
	const screenshotDir = join(pluginRoot, "agent/browser_screenshots");
	const screenshotPath = join(screenshotDir, `screenshot-${timestamp}.png`);

	// Create directory if it doesn't exist
	if (!existsSync(screenshotDir)) {
		mkdirSync(screenshotDir, { recursive: true });
	}

	const context = page.context();
	const client = await context.newCDPSession(page);
	const screenshotResult = await client.send("Page.captureScreenshot", {
		format: "png",
		quality: 100,
		fromSurface: false,
	});

	// Save the base64 screenshot data to file with resizing if needed
	const fs = await import("node:fs");
	const sharp = (await import("sharp")).default;
	const buffer = Buffer.from(screenshotResult.data, "base64");

	// Check image dimensions
	const image = sharp(buffer);
	const metadata = await image.metadata();
	const { width, height } = metadata;

	let finalBuffer: Buffer = buffer;

	// Only resize if image exceeds 2000x2000
	if (width && height && (width > 2000 || height > 2000)) {
		finalBuffer = await sharp(buffer)
			.resize(2000, 2000, {
				fit: "inside",
				withoutEnlargement: true,
			})
			.png()
			.toBuffer();
	}

	fs.writeFileSync(screenshotPath, finalBuffer);
	return screenshotPath;
}
