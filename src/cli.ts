#!/usr/bin/env node
import {
	existsSync,
	mkdirSync,
	readFileSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Stagehand } from "@browserbasehq/stagehand";
import dotenv from "dotenv";
import type {
	Browser,
	CDPSession,
	Page as PlaywrightPage,
} from "playwright-core";
import { chromium } from "playwright-core";

// CDP Protocol types for event handlers
interface CDPNetworkRequest {
	url: string;
	method: string;
	headers: Record<string, string>;
	postData?: string;
}

interface CDPNetworkRequestWillBeSentParams {
	requestId: string;
	request: CDPNetworkRequest;
	type?: string;
}

interface CDPNetworkResponseReceivedParams {
	requestId: string;
	response: {
		status: number;
		headers: Record<string, string>;
	};
}

interface CDPRemoteObject {
	value?: unknown;
	description?: string;
}

interface CDPStackFrame {
	url?: string;
	lineNumber?: number;
}

interface CDPConsoleAPICalledParams {
	type: string;
	args: CDPRemoteObject[];
	stackTrace?: {
		callFrames?: CDPStackFrame[];
	};
}

interface CDPExceptionThrownParams {
	exceptionDetails?: {
		text?: string;
		url?: string;
		lineNumber?: number;
	};
}

// Browser state with dual page references (same tab, different APIs)
// Stagehand Page for AI operations, Playwright Page for CDP operations
interface BrowserState {
	stagehand: Stagehand;
	stagehandPage: ReturnType<Stagehand["context"]["pages"]>[0]; // Stagehand Page for AI methods
	playwrightPage: PlaywrightPage; // Playwright Page for CDP operations
	cdpClient: CDPSession; // Reusable CDP session
}

import { z } from "zod";
import { findLocalChrome, prepareChromeProfile } from "./browser-utils.js";
import {
	getStealthInitScript,
	STEALTH_CHROME_ARGS,
	STEALTH_VIEWPORT,
} from "./stealth.js";

// Validate ES module environment
if (!import.meta.url) {
	console.error("Error: This script must be run as an ES module");
	console.error(
		'Ensure your package.json has "type": "module" and Node.js version is 14+',
	);
	process.exit(1);
}

// Resolve plugin root directory from script location
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
// Check if running compiled (dist/src/cli.js) or via tsx (src/cli.ts)
const isCompiled = __dirname.includes("/dist/");
const PLUGIN_ROOT = isCompiled
	? resolve(__dirname, "..", "..") // dist/src -> root
	: resolve(__dirname, ".."); // src -> root

// Load .env from plugin root directory
dotenv.config({ path: join(PLUGIN_ROOT, ".env"), quiet: true });

// Check for API key
if (!process.env.ANTHROPIC_API_KEY) {
	console.error("Error: ANTHROPIC_API_KEY not found.");
	console.error("\nTo set up your API key, choose one option:");
	console.error(
		'  1. (RECOMMENDED) Export in terminal: export ANTHROPIC_API_KEY="your-api-key"',
	);
	console.error("  2. Create a .env file: cp .env.example .env");
	console.error("     Then edit .env and add your API key");
	process.exit(1);
}

// Persistent browser state - dual page references to same tab (Stagehand v3)
let stagehandInstance: Stagehand | null = null;
let playwrightBrowser: Browser | null = null; // Playwright browser connection for CDP access
let stagehandPage: ReturnType<Stagehand["context"]["pages"]>[0] | null = null; // Stagehand Page for AI methods
let playwrightPage: PlaywrightPage | null = null; // Playwright Page for CDP operations
let cdpClient: CDPSession | null = null; // Reusable CDP session (created once, never leaked)

// DevTools capture state
interface NetworkRequest {
	id: string;
	url: string;
	method: string;
	type: string;
	timestamp: string;
	status?: number;
	responseHeaders?: Record<string, string>;
}

interface ConsoleMessage {
	type: string;
	text: string;
	timestamp: string;
	url?: string;
	lineNumber?: number;
}

const capturedNetworkRequests: Map<string, NetworkRequest> = new Map();
const capturedConsoleMessages: ConsoleMessage[] = [];

// File paths for persisting DevTools data across CLI invocations
const NETWORK_DATA_FILE = join(PLUGIN_ROOT, ".devtools-network.json");
const CONSOLE_DATA_FILE = join(PLUGIN_ROOT, ".devtools-console.json");

// Load persisted data on startup
function loadPersistedData() {
	try {
		if (existsSync(NETWORK_DATA_FILE)) {
			const data = JSON.parse(readFileSync(NETWORK_DATA_FILE, "utf8"));
			for (const req of data) {
				capturedNetworkRequests.set(req.id, req);
			}
		}
	} catch {
		/* ignore */
	}

	try {
		if (existsSync(CONSOLE_DATA_FILE)) {
			const data = JSON.parse(readFileSync(CONSOLE_DATA_FILE, "utf8"));
			capturedConsoleMessages.push(...data);
		}
	} catch {
		/* ignore */
	}
}

// Save data to files
function persistData() {
	try {
		writeFileSync(
			NETWORK_DATA_FILE,
			JSON.stringify(Array.from(capturedNetworkRequests.values()), null, 2),
		);
		writeFileSync(
			CONSOLE_DATA_FILE,
			JSON.stringify(capturedConsoleMessages, null, 2),
		);
	} catch {
		/* ignore */
	}
}

// Load on module init
loadPersistedData();

// Helper: Wait for page to become ready
async function waitForPageReady(
	page: PlaywrightPage,
	maxRetries = 30,
): Promise<void> {
	for (let i = 0; i < maxRetries; i++) {
		try {
			await page.evaluate(() => document.readyState);
			return;
		} catch {
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
	}
	throw new Error("Page failed to become ready after 3 seconds");
}

// Helper: Setup CDP monitoring for network and console
async function setupCDPMonitoring(client: CDPSession): Promise<void> {
	// Configure downloads
	const downloadsPath = join(PLUGIN_ROOT, "agent", "downloads");
	if (!existsSync(downloadsPath)) {
		mkdirSync(downloadsPath, { recursive: true });
	}

	await client.send("Browser.setDownloadBehavior", {
		behavior: "allow",
		downloadPath: downloadsPath,
		eventsEnabled: true,
	});

	// Enable Network monitoring
	await client.send("Network.enable");

	// Listen to network requests
	client.on(
		"Network.requestWillBeSent",
		(params: CDPNetworkRequestWillBeSentParams) => {
			const request = params.request;
			capturedNetworkRequests.set(params.requestId, {
				id: params.requestId,
				url: request.url,
				method: request.method,
				type: params.type || "Other",
				timestamp: new Date().toISOString(),
			});
			persistData();
		},
	);

	// Listen to network responses
	client.on(
		"Network.responseReceived",
		(params: CDPNetworkResponseReceivedParams) => {
			const existing = capturedNetworkRequests.get(params.requestId);
			if (existing) {
				existing.status = params.response.status;
				existing.responseHeaders = params.response.headers;
				persistData();
			}
		},
	);

	// Enable Runtime for console messages
	await client.send("Runtime.enable");

	// Listen to console messages
	client.on("Runtime.consoleAPICalled", (params: CDPConsoleAPICalledParams) => {
		const text = params.args
			.map(
				(arg: CDPRemoteObject) => arg.value || arg.description || String(arg),
			)
			.join(" ");

		capturedConsoleMessages.push({
			type: params.type,
			text: text,
			timestamp: new Date().toISOString(),
			url: params.stackTrace?.callFrames?.[0]?.url,
			lineNumber: params.stackTrace?.callFrames?.[0]?.lineNumber,
		});
		persistData();
	});

	// Listen to exceptions
	client.on("Runtime.exceptionThrown", (params: CDPExceptionThrownParams) => {
		capturedConsoleMessages.push({
			type: "error",
			text: params.exceptionDetails?.text || "Exception thrown",
			timestamp: new Date().toISOString(),
			url: params.exceptionDetails?.url,
			lineNumber: params.exceptionDetails?.lineNumber,
		});
		persistData();
	});
}

// Helper: Take screenshot using shared CDP client (no session leak)
async function takeScreenshotWithCDP(
	client: CDPSession,
	pluginRoot: string,
): Promise<string> {
	const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
	const screenshotDir = join(pluginRoot, "agent/browser_screenshots");
	const screenshotPath = join(screenshotDir, `screenshot-${timestamp}.png`);

	if (!existsSync(screenshotDir)) {
		mkdirSync(screenshotDir, { recursive: true });
	}

	const screenshotResult = await client.send("Page.captureScreenshot", {
		format: "png",
		quality: 100,
		fromSurface: false,
	});

	const fs = await import("node:fs");
	const sharp = (await import("sharp")).default;
	const buffer = Buffer.from(screenshotResult.data, "base64");

	const image = sharp(buffer);
	const metadata = await image.metadata();
	const { width, height } = metadata;

	let finalBuffer: Buffer = buffer;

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

// File to persist browser endpoint for reconnection across CLI invocations
const BROWSER_ENDPOINT_FILE = join(PLUGIN_ROOT, ".browser-endpoint");

// Track if we're in reconnected mode (Playwright only, no Stagehand AI features)
let isReconnectedMode = false;

// Try to reconnect to existing browser, returns null if not possible
async function tryReconnectToBrowser(): Promise<BrowserState | null> {
	if (!existsSync(BROWSER_ENDPOINT_FILE)) {
		return null;
	}

	try {
		const endpointUrl = readFileSync(BROWSER_ENDPOINT_FILE, "utf8").trim();

		// Try to connect via Playwright CDP
		playwrightBrowser = await chromium.connectOverCDP(endpointUrl);

		const pwContext = playwrightBrowser.contexts()[0];
		if (!pwContext) {
			throw new Error("No browser context found");
		}

		const pwPages = pwContext.pages();
		playwrightPage = pwPages.length > 0 ? pwPages[0] : await pwContext.newPage();

		// Wait for page to be ready
		await waitForPageReady(playwrightPage);

		// Create CDP session
		cdpClient = await pwContext.newCDPSession(playwrightPage);
		await setupCDPMonitoring(cdpClient);

		// Mark as reconnected mode - Stagehand AI features won't work
		isReconnectedMode = true;

		// Return with null stagehand - AI features won't be available
		return {
			stagehand: null as unknown as Stagehand, // Placeholder - AI commands will check isReconnectedMode
			stagehandPage: playwrightPage as unknown as ReturnType<Stagehand["context"]["pages"]>[0],
			playwrightPage: playwrightPage,
			cdpClient: cdpClient,
		};
	} catch {
		// Browser is gone, clean up endpoint file
		try {
			unlinkSync(BROWSER_ENDPOINT_FILE);
		} catch { /* ignore */ }
		return null;
	}
}

// Main browser initialization - Dual Page Architecture (Stagehand v3)
// Both pages reference the SAME browser tab, different APIs for different purposes
async function initBrowser(): Promise<BrowserState> {
	// Return cached state if already initialized (same process)
	if (stagehandInstance && stagehandPage && playwrightPage && cdpClient) {
		return {
			stagehand: stagehandInstance,
			stagehandPage: stagehandPage,
			playwrightPage: playwrightPage,
			cdpClient: cdpClient,
		};
	}

	// Try to reconnect to existing browser (across processes)
	const reconnected = await tryReconnectToBrowser();
	if (reconnected) {
		return reconnected;
	}

	// Launch new browser
	const chromePath = findLocalChrome();
	if (!chromePath) {
		throw new Error("Could not find Chrome installation");
	}

	const userDataDir = join(PLUGIN_ROOT, ".chrome-profile");

	// Initialize Stagehand v3
	stagehandInstance = new Stagehand({
		env: "LOCAL",
		verbose: 0,
		model: "anthropic/claude-haiku-4-5-20251001",
		localBrowserLaunchOptions: {
			headless: false,
			executablePath: chromePath,
			userDataDir: userDataDir,
			preserveUserDataDir: true,
			viewport: STEALTH_VIEWPORT,
			args: STEALTH_CHROME_ARGS,
			locale: "en-US",
		},
	});

	await stagehandInstance.init();

	// Save endpoint for future reconnection
	const endpointUrl = stagehandInstance.connectURL();
	writeFileSync(BROWSER_ENDPOINT_FILE, endpointUrl);

	// Get Stagehand's context and inject stealth script
	const stagehandContext = stagehandInstance.context;
	await stagehandContext.addInitScript({ content: getStealthInitScript() });

	// Get or create Stagehand page for AI operations
	const stagehandPages = stagehandContext.pages();
	stagehandPage =
		stagehandPages.length > 0
			? stagehandPages[0]
			: await stagehandContext.newPage();

	// Connect Playwright to Stagehand's browser via CDP for DevTools access
	// This connects to the SAME browser instance, giving access to the same tabs
	playwrightBrowser = await chromium.connectOverCDP(endpointUrl);

	const pwContext = playwrightBrowser.contexts()[0];
	const pwPages = pwContext.pages();

	// Get the Playwright page - this is the same tab as stagehandPage
	playwrightPage =
		pwPages.length > 0 ? pwPages[0] : await pwContext.newPage();

	// Wait for page to be ready
	await waitForPageReady(playwrightPage);

	// Create ONE reusable CDP session (never leaked)
	cdpClient = await pwContext.newCDPSession(playwrightPage);

	// Setup network and console monitoring on this single CDP session
	await setupCDPMonitoring(cdpClient);

	// Verify initialization
	if (!stagehandInstance || !stagehandPage || !playwrightPage || !cdpClient) {
		throw new Error("Browser initialization failed");
	}

	return {
		stagehand: stagehandInstance,
		stagehandPage: stagehandPage,
		playwrightPage: playwrightPage,
		cdpClient: cdpClient,
	};
}

async function closeBrowser() {
	// Detach CDP session first (prevent leaks)
	if (cdpClient) {
		try {
			await cdpClient.detach();
		} catch {
			// Ignore detach errors
		}
		cdpClient = null;
	}

	// Close Playwright browser connection
	if (playwrightBrowser) {
		try {
			await playwrightBrowser.close();
		} catch {
			// Ignore close errors
		}
		playwrightBrowser = null;
	}

	// Close Stagehand which manages the actual Chrome process
	if (stagehandInstance) {
		try {
			await stagehandInstance.close();
		} catch (error) {
			console.error(
				"Error closing Stagehand:",
				error instanceof Error ? error.message : String(error),
			);
		}
		stagehandInstance = null;
		stagehandPage = null;
		playwrightPage = null;
	}

	// Remove endpoint file so next invocation launches fresh browser
	try {
		if (existsSync(BROWSER_ENDPOINT_FILE)) {
			unlinkSync(BROWSER_ENDPOINT_FILE);
		}
	} catch {
		// Ignore cleanup errors
	}
}

// CLI commands
async function navigate(url: string) {
	try {
		const { stagehand, stagehandPage: shPage, cdpClient } = await initBrowser();
		// Navigate using Stagehand page (Stagehand v3 pattern)
		await shPage.goto(url, { waitUntil: "domcontentloaded" });
		// Sync Stagehand's active page
		stagehand.context.setActivePage(shPage);
		// Take screenshot using shared CDP client (no leak)
		const screenshotPath = await takeScreenshotWithCDP(cdpClient, PLUGIN_ROOT);
		return {
			success: true,
			message: `Successfully navigated to ${url}`,
			screenshot: screenshotPath,
		};
	} catch (error) {
		return {
			success: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

async function act(action: string) {
	try {
		const { stagehand, stagehandPage: shPage, playwrightPage: pwPage, cdpClient } = await initBrowser();
		// Check if in reconnected mode (no Stagehand AI features)
		if (isReconnectedMode) {
			return {
				success: false,
				error: "AI features unavailable in reconnected session. Run 'browser close' first, then try again.",
			};
		}
		// Check if page is loaded (use playwrightPage for URL check)
		if (pwPage.url() === "about:blank") {
			return {
				success: false,
				error: "No page loaded. Navigate first with: browser navigate <url>",
			};
		}
		// Use stagehand.act() with page option (Stagehand v3 pattern)
		await stagehand.act(action, { page: shPage });
		// Take screenshot using shared CDP client (no leak)
		const screenshotPath = await takeScreenshotWithCDP(cdpClient, PLUGIN_ROOT);
		return {
			success: true,
			message: `Successfully performed action: ${action}`,
			screenshot: screenshotPath,
		};
	} catch (error) {
		return {
			success: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

async function extract(instruction: string, schema?: Record<string, string>) {
	try {
		const { stagehand, stagehandPage: shPage, playwrightPage: pwPage, cdpClient } = await initBrowser();

		// Check if in reconnected mode (no Stagehand AI features)
		if (isReconnectedMode) {
			return {
				success: false,
				error: "AI features unavailable in reconnected session. Run 'browser close' first, then try again.",
			};
		}

		// Check if page is loaded (use playwrightPage for URL check)
		if (pwPage.url() === "about:blank") {
			return {
				success: false,
				error: "No page loaded. Navigate first with: browser navigate <url>",
			};
		}

		let zodSchemaObject: z.ZodObject<Record<string, z.ZodTypeAny>> | undefined;

		// Try to convert schema to Zod if provided
		if (schema) {
			try {
				const zodSchema: Record<string, z.ZodTypeAny> = {};
				let hasValidTypes = true;

				for (const [key, type] of Object.entries(schema)) {
					switch (type) {
						case "string":
							zodSchema[key] = z.string();
							break;
						case "number":
							zodSchema[key] = z.number();
							break;
						case "boolean":
							zodSchema[key] = z.boolean();
							break;
						default:
							console.error(
								`Warning: Unsupported schema type "${type}" for field "${key}". Proceeding without schema validation.`,
							);
							hasValidTypes = false;
							break;
					}
				}

				if (hasValidTypes && Object.keys(zodSchema).length > 0) {
					zodSchemaObject = z.object(zodSchema);
				}
			} catch (schemaError) {
				console.error(
					"Warning: Failed to convert schema. Proceeding without schema validation:",
					schemaError instanceof Error
						? schemaError.message
						: String(schemaError),
				);
			}
		}

		// Extract using stagehand.extract() with page option (Stagehand v3 pattern)
		let result: unknown;
		if (zodSchemaObject) {
			result = await stagehand.extract(instruction, zodSchemaObject, { page: shPage });
		} else {
			// Schema-less extraction (Stagehand v3 supports this)
			result = await stagehand.extract(instruction, z.object({ data: z.string() }), { page: shPage });
		}

		// Take screenshot using shared CDP client (no leak)
		const screenshotPath = await takeScreenshotWithCDP(cdpClient, PLUGIN_ROOT);
		return {
			success: true,
			message: `Successfully extracted data: ${JSON.stringify(result)}`,
			screenshot: screenshotPath,
		};
	} catch (error) {
		return {
			success: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

async function observe(query: string) {
	try {
		const { stagehand, stagehandPage: shPage, playwrightPage: pwPage, cdpClient } = await initBrowser();
		// Check if in reconnected mode (no Stagehand AI features)
		if (isReconnectedMode) {
			return {
				success: false,
				error: "AI features unavailable in reconnected session. Run 'browser close' first, then try again.",
			};
		}
		// Check if page is loaded (use playwrightPage for URL check)
		if (pwPage.url() === "about:blank") {
			return {
				success: false,
				error: "No page loaded. Navigate first with: browser navigate <url>",
			};
		}
		// Use stagehand.observe() with page option (Stagehand v3 pattern)
		const actions = await stagehand.observe(query, { page: shPage });
		// Take screenshot using shared CDP client (no leak)
		const screenshotPath = await takeScreenshotWithCDP(cdpClient, PLUGIN_ROOT);
		return {
			success: true,
			message: `Successfully observed: ${JSON.stringify(actions)}`,
			screenshot: screenshotPath,
		};
	} catch (error) {
		return {
			success: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

async function screenshot() {
	try {
		const { playwrightPage: pwPage, cdpClient } = await initBrowser();
		// Check if page is loaded
		if (pwPage.url() === "about:blank") {
			return {
				success: false,
				error: "No page loaded. Navigate first with: browser navigate <url>",
			};
		}
		// Take screenshot using shared CDP client (no leak)
		const screenshotPath = await takeScreenshotWithCDP(cdpClient, PLUGIN_ROOT);
		return {
			success: true,
			screenshot: screenshotPath,
		};
	} catch (error) {
		return {
			success: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

// DevTools commands
async function network(filter?: string) {
	try {
		await initBrowser();

		let requests = Array.from(capturedNetworkRequests.values());

		// Apply filter if provided
		if (filter) {
			const filterLower = filter.toLowerCase();
			requests = requests.filter(
				(req) =>
					req.url.toLowerCase().includes(filterLower) ||
					req.type.toLowerCase().includes(filterLower) ||
					req.method.toLowerCase().includes(filterLower),
			);
		}

		// Sort by timestamp (most recent first)
		requests.sort(
			(a, b) =>
				new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
		);

		// Limit to last 50 requests to keep output manageable
		const limitedRequests = requests.slice(0, 50);

		return {
			success: true,
			total: capturedNetworkRequests.size,
			filtered: limitedRequests.length,
			requests: limitedRequests.map((req) => ({
				id: req.id, // Expose ID for use with network-get command
				method: req.method,
				url: req.url,
				type: req.type,
				status: req.status || "pending",
				timestamp: req.timestamp,
			})),
		};
	} catch (error) {
		return {
			success: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

async function networkGet(requestId: string) {
	try {
		await initBrowser();

		if (!cdpClient) {
			throw new Error("CDP client not initialized");
		}

		const request = capturedNetworkRequests.get(requestId);
		if (!request) {
			throw new Error(`Request ${requestId} not found`);
		}

		// Try to get response body
		let body: string | undefined;
		try {
			const bodyResponse = await cdpClient.send("Network.getResponseBody", {
				requestId,
			});
			body = bodyResponse.body;
		} catch {
			body = undefined; // Body may not be available
		}

		return {
			success: true,
			request: {
				...request,
				body: body
					? body.length > 5000
						? `${body.substring(0, 5000)}...(truncated)`
						: body
					: null,
			},
		};
	} catch (error) {
		return {
			success: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

async function consoleMessages(filter?: string) {
	try {
		await initBrowser();

		let messages = [...capturedConsoleMessages];

		// Apply filter if provided
		if (filter) {
			const filterLower = filter.toLowerCase();
			messages = messages.filter(
				(msg) =>
					msg.text.toLowerCase().includes(filterLower) ||
					msg.type.toLowerCase().includes(filterLower),
			);
		}

		// Sort by timestamp (most recent first)
		messages.sort(
			(a, b) =>
				new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
		);

		// Limit to last 100 messages
		const limitedMessages = messages.slice(0, 100);

		return {
			success: true,
			total: capturedConsoleMessages.length,
			filtered: limitedMessages.length,
			messages: limitedMessages.map((msg) => ({
				type: msg.type,
				text:
					msg.text.length > 500 ? `${msg.text.substring(0, 500)}...` : msg.text,
				timestamp: msg.timestamp,
				source: msg.url ? `${msg.url}:${msg.lineNumber}` : undefined,
			})),
		};
	} catch (error) {
		return {
			success: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

async function evaluate(expression: string) {
	try {
		const { playwrightPage: pwPage, cdpClient } = await initBrowser();

		// Check if page is loaded - this was the main bug causing eval on about:blank
		if (pwPage.url() === "about:blank") {
			return {
				success: false,
				error: "No page loaded. Navigate first with: browser navigate <url>",
			};
		}

		const result = await cdpClient.send("Runtime.evaluate", {
			expression,
			returnByValue: true,
			awaitPromise: true,
		});

		if (result.exceptionDetails) {
			throw new Error(result.exceptionDetails.text || "Evaluation error");
		}

		return {
			success: true,
			result: result.result.value,
			type: result.result.type,
		};
	} catch (error) {
		return {
			success: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

async function clearDevtools() {
	capturedNetworkRequests.clear();
	capturedConsoleMessages.length = 0;

	// Delete persisted files
	try {
		if (existsSync(NETWORK_DATA_FILE)) unlinkSync(NETWORK_DATA_FILE);
		if (existsSync(CONSOLE_DATA_FILE)) unlinkSync(CONSOLE_DATA_FILE);
	} catch {
		/* ignore */
	}

	return {
		success: true,
		message: "Cleared network requests and console messages",
	};
}

async function extractDesign(url?: string) {
	try {
		const { stagehand, stagehandPage: shPage, playwrightPage: pwPage, cdpClient } = await initBrowser();

		// If URL provided, navigate first using Stagehand page
		if (url) {
			const normalizedUrl = url.startsWith("http") ? url : `https://${url}`;
			await shPage.goto(normalizedUrl, {
				waitUntil: "domcontentloaded",
				timeoutMs: 30000,
			});
			// Sync Stagehand's active page (Stagehand v3 pattern)
			stagehand.context.setActivePage(shPage);
			// Wait for JS hydration (SPAs need this)
			await new Promise((r) => setTimeout(r, 5000));
		}

		// Check if we're on a real page (use playwrightPage for URL check)
		const currentUrl = pwPage.url();
		if (currentUrl === "about:blank") {
			return {
				success: false,
				error:
					"No page loaded. Usage: browser design <url> or navigate first with: browser navigate <url>",
			};
		}

		// Dynamic import to keep main CLI lean
		const { extractDesignTokens } = await import("./design-extractor.js");

		// Use playwrightPage for design extraction (needs CDP access)
		const tokens = await extractDesignTokens(pwPage);
		// Take screenshot using shared CDP client (no leak)
		const screenshotPath = await takeScreenshotWithCDP(cdpClient, PLUGIN_ROOT);

		// Human-readable summary + full JSON
		const summary = [
			`${tokens.colors.palette.length} colors`,
			`${tokens.typography.styles.length} typography styles`,
			`${tokens.spacing.values.length} spacing values`,
			`${tokens.borders.length} border patterns`,
			`${tokens.buttons.length} button variants`,
			`${tokens.breakpoints.length} breakpoints`,
		].join(", ");

		return {
			success: true,
			message: `Design tokens extracted: ${summary}`,
			designTokens: tokens,
			screenshot: screenshotPath,
		};
	} catch (error) {
		return {
			success: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

// Main CLI handler
async function main() {
	// Prepare Chrome profile on first run
	prepareChromeProfile(PLUGIN_ROOT);

	const args = process.argv.slice(2);
	const command = args[0];

	try {
		let result: { success: boolean; [key: string]: unknown };

		switch (command) {
			case "navigate":
				if (args.length < 2) {
					throw new Error("Usage: browser navigate <url>");
				}
				result = await navigate(args[1]);
				break;

			case "act":
				if (args.length < 2) {
					throw new Error('Usage: browser act "<action>"');
				}
				result = await act(args.slice(1).join(" "));
				break;

			case "extract": {
				if (args.length < 2) {
					throw new Error(
						'Usage: browser extract "<instruction>" [\'{"field": "type"}\']',
					);
				}
				const instruction = args[1];
				const schema = args[2] ? JSON.parse(args[2]) : undefined;
				result = await extract(instruction, schema);
				break;
			}

			case "observe":
				if (args.length < 2) {
					throw new Error('Usage: browser observe "<query>"');
				}
				result = await observe(args.slice(1).join(" "));
				break;

			case "screenshot":
				result = await screenshot();
				break;

			case "close":
				await closeBrowser();
				result = { success: true, message: "Browser closed" };
				break;

			// DevTools commands
			case "network":
				result = await network(args[1]);
				break;

			case "network-get":
				if (args.length < 2) {
					throw new Error("Usage: browser network-get <requestId>");
				}
				result = await networkGet(args[1]);
				break;

			case "console":
				result = await consoleMessages(args[1]);
				break;

			case "eval":
				if (args.length < 2) {
					throw new Error('Usage: browser eval "<javascript>"');
				}
				result = await evaluate(args.slice(1).join(" "));
				break;

			case "clear":
				result = await clearDevtools();
				break;

			case "design":
				result = await extractDesign(args[1]);
				break;

			default:
				throw new Error(
					`Unknown command: ${command}\nAvailable commands: navigate, act, extract, observe, screenshot, close, network, network-get, console, eval, clear, design\n\nUsage: browser design <url>  - Extract design tokens from a webpage`,
				);
		}

		console.log(JSON.stringify(result, null, 2));

		// Browser stays open for multi-command tasks
		// User must explicitly close with: browser close
		process.exit(0);
	} catch (error) {
		// Don't close browser on error - let user debug
		console.error(
			JSON.stringify(
				{
					success: false,
					error: error instanceof Error ? error.message : String(error),
				},
				null,
				2,
			),
		);
		process.exit(1);
	}
}

// Handle cleanup
process.on("SIGINT", async () => {
	await closeBrowser();
	process.exit(0);
});

process.on("SIGTERM", async () => {
	await closeBrowser();
	process.exit(0);
});

main().catch(console.error);
