import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Stagehand } from "@browserbasehq/stagehand";
import dotenv from "dotenv";
import { chromium } from "playwright-core";
import { findLocalChrome } from "./browser-utils.js";

dotenv.config();

// CDP Protocol types
interface CDPNetworkRequestWillBeSentParams {
	requestId: string;
	request: {
		url: string;
		method: string;
		headers: Record<string, string>;
		postData?: string;
	};
}

interface CDPNetworkResponseReceivedParams {
	requestId: string;
	response: {
		url: string;
		status: number;
		headers: Record<string, string>;
	};
}

interface NetworkRequest {
	url: string;
	method: string;
	headers: Record<string, string>;
	postData?: string;
	timestamp: string;
}

interface NetworkResponse {
	url: string;
	status: number;
	headers: Record<string, string>;
	body?: string;
	timestamp: string;
}

const capturedRequests: NetworkRequest[] = [];
const capturedResponses: NetworkResponse[] = [];

async function main() {
	const url = process.argv[2] || "";

	const chromePath = findLocalChrome();
	if (!chromePath) {
		throw new Error("Could not find Chrome installation");
	}

	const tempUserDataDir = join(process.cwd(), ".chrome-profile"); // Use main profile

	console.log("Initializing Stagehand with your profile...");

	// Initialize Stagehand v3 - let it manage browser lifecycle
	const stagehand = new Stagehand({
		env: "LOCAL",
		verbose: 1,
		model: "anthropic/claude-haiku-4-5-20251001",
		localBrowserLaunchOptions: {
			headless: false,
			executablePath: chromePath,
			userDataDir: tempUserDataDir,
			preserveUserDataDir: true,
		},
	});

	await stagehand.init();

	console.log("Stagehand initialized, connecting Playwright for CDP access...");

	// Connect Playwright to Stagehand's browser for CDP access
	const browser = await chromium.connectOverCDP(stagehand.connectURL());
	const pwContext = browser.contexts()[0];
	const page = pwContext.pages()[0] || (await pwContext.newPage());

	// Get CDP session for network monitoring
	const client = await pwContext.newCDPSession(page);

	// Enable network tracking
	await client.send("Network.enable");

	console.log("Network monitoring enabled\n");

	// Listen to network requests
	client.on(
		"Network.requestWillBeSent",
		(params: CDPNetworkRequestWillBeSentParams) => {
			const request = params.request;

			// Capture all API calls
			if (
				request.url.includes("circleback.ai/api/") ||
				request.url.includes("circleback.ai/trpc/")
			) {
				capturedRequests.push({
					url: request.url,
					method: request.method,
					headers: request.headers,
					postData: request.postData,
					timestamp: new Date().toISOString(),
				});

				console.log(`[${request.method}] ${request.url}`);
				if (request.postData) {
					try {
						const parsed = JSON.parse(request.postData);
						console.log(
							`  Body: ${JSON.stringify(parsed, null, 2).substring(0, 300)}`,
						);
					} catch {
						console.log(`  Body: ${request.postData.substring(0, 200)}`);
					}
				}
			}
		},
	);

	// Listen to network responses
	client.on(
		"Network.responseReceived",
		async (params: CDPNetworkResponseReceivedParams) => {
			const response = params.response;

			// Capture API responses
			if (
				response.url.includes("circleback.ai/api/") ||
				response.url.includes("circleback.ai/trpc/")
			) {
				try {
					const bodyResponse = await client.send("Network.getResponseBody", {
						requestId: params.requestId,
					});

					capturedResponses.push({
						url: response.url,
						status: response.status,
						headers: response.headers,
						body: bodyResponse.body,
						timestamp: new Date().toISOString(),
					});

					console.log(`  -> ${response.status}`);
					if (bodyResponse.body) {
						try {
							const parsed = JSON.parse(bodyResponse.body);
							console.log(
								`  Response: ${JSON.stringify(parsed, null, 2).substring(0, 300)}\n`,
							);
						} catch {
							console.log(
								`  Response: ${bodyResponse.body.substring(0, 200)}\n`,
							);
						}
					}
				} catch (_error) {
					// Body might not be available
				}
			}
		},
	);

	console.log(`Navigating to ${url}...\n`);

	try {
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 });
		console.log("Page loaded!\n");
	} catch (_error) {
		console.log("Page load timeout, but continuing...\n");
	}

	// Wait for API calls
	await new Promise((resolve) => setTimeout(resolve, 5000));

	// Try to navigate to meetings page if logged in
	try {
		console.log("Attempting to navigate to meetings...\n");
		await page.goto("https://app.circleback.ai/meetings", {
			waitUntil: "domcontentloaded",
			timeout: 15000,
		});
		await new Promise((resolve) => setTimeout(resolve, 5000));
	} catch (_error) {
		console.log("Could not navigate to meetings page\n");
	}

	// Save captured data
	const outputFile = join(process.cwd(), "network-capture-interactive.json");
	writeFileSync(
		outputFile,
		JSON.stringify(
			{
				requests: capturedRequests,
				responses: capturedResponses,
			},
			null,
			2,
		),
	);

	console.log(
		`\n\nCaptured ${capturedRequests.length} requests and ${capturedResponses.length} responses`,
	);
	console.log(`Saved to: ${outputFile}`);

	await browser.close();
	await stagehand.close();
}

main().catch(console.error);
