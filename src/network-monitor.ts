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
	const url = process.argv[2];
	if (!url) {
		console.error("Usage: npx tsx src/network-monitor.ts <url>");
		process.exit(1);
	}

	const chromePath = findLocalChrome();
	if (!chromePath) {
		throw new Error("Could not find Chrome installation");
	}

	const tempUserDataDir = join(process.cwd(), ".chrome-profile");

	console.log("Initializing Stagehand...");

	// Initialize Stagehand v3 - let it manage browser lifecycle
	const stagehand = new Stagehand({
		env: "LOCAL",
		verbose: 0,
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

	console.log("Network monitoring enabled");

	// Listen to network requests
	client.on(
		"Network.requestWillBeSent",
		(params: CDPNetworkRequestWillBeSentParams) => {
			const request = params.request;

			// Only capture API calls (not images, fonts, etc.)
			if (
				request.url.includes("/api/") ||
				request.url.includes(".json") ||
				request.url.match(/graphql|trpc|rpc/i)
			) {
				capturedRequests.push({
					url: request.url,
					method: request.method,
					headers: request.headers,
					postData: request.postData,
					timestamp: new Date().toISOString(),
				});

				console.log(`\n[REQUEST] ${request.method} ${request.url}`);
				if (request.postData) {
					console.log(`[BODY] ${request.postData.substring(0, 200)}...`);
				}
			}
		},
	);

	// Listen to network responses
	client.on(
		"Network.responseReceived",
		async (params: CDPNetworkResponseReceivedParams) => {
			const response = params.response;

			// Only capture API responses
			if (
				response.url.includes("/api/") ||
				response.url.includes(".json") ||
				response.url.match(/graphql|trpc|rpc/i)
			) {
				try {
					// Get response body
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

					console.log(`\n[RESPONSE] ${response.status} ${response.url}`);
					console.log(`[BODY] ${bodyResponse.body.substring(0, 200)}...`);
				} catch (_error) {
					// Body might not be available for all responses
				}
			}
		},
	);

	console.log(`\nNavigating to ${url}...`);
	await page.goto(url, { waitUntil: "networkidle" });

	console.log(
		"\nNavigation complete. Waiting 10 seconds for additional requests...",
	);
	await new Promise((resolve) => setTimeout(resolve, 10000));

	// Save captured data
	const outputFile = join(process.cwd(), "network-capture.json");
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
