/**
 * Design Token Extractor
 *
 * Analyzes live webpages to extract design system tokens including:
 * - Color palette with CSS custom properties
 * - Typography styles (fonts, sizes, weights, line heights)
 * - Spacing scale detection (4px/8px grid systems)
 * - Border radius, shadows, and border patterns
 * - Component styles (buttons, inputs, links)
 * - Responsive breakpoints from media queries
 * - CSS framework detection (Tailwind, Bootstrap, MUI, etc.)
 *
 * Uses Playwright's page.evaluate() to run extraction logic in the browser context.
 */

import type { Page } from "playwright-core";

// ============================================================
// Type Definitions
// ============================================================

export interface DesignTokens {
	url: string;
	extractedAt: string;
	colors: ColorPalette;
	typography: TypographyResult;
	spacing: SpacingScale;
	borderRadius: BorderRadiusValue[];
	borders: BorderPattern[];
	shadows: ShadowValue[];
	buttons: ButtonStyle[];
	inputs: InputStyle[];
	links: LinkStyle[];
	breakpoints: BreakpointValue[];
	frameworks: FrameworkDetection[];
}

export interface ColorPalette {
	palette: ColorEntry[];
	cssVariables: Record<string, string>;
}

export interface ColorEntry {
	hex: string;
	rgb: string;
	count: number;
	confidence: "high" | "medium" | "low";
}

export interface TypographyStyle {
	context: string;
	family: string;
	size: string;
	weight: number;
	lineHeight: string;
}

export interface TypographyResult {
	styles: TypographyStyle[];
	sources: FontSources;
}

export interface FontSources {
	googleFonts: string[];
	adobeFonts: boolean;
	variableFonts: boolean;
}

export interface BorderPattern {
	width: string;
	style: string;
	color: string;
	count: number;
	elements: string[];
	confidence: "high" | "medium" | "low";
}

export interface SpacingScale {
	scale: string;
	values: SpacingValue[];
}

export interface SpacingValue {
	px: string;
	rem: string;
	count: number;
}

export interface BorderRadiusValue {
	value: string;
	count: number;
	elements: string[];
	confidence: "high" | "medium" | "low";
}

export interface ShadowValue {
	value: string;
	count: number;
	confidence: "high" | "medium" | "low";
}

export interface ButtonStyle {
	default: Record<string, string>;
	hover?: Record<string, string>;
}

export interface InputStyle {
	default: Record<string, string>;
	focus?: Record<string, string>;
}

export interface LinkStyle {
	color: string;
	textDecoration: string;
	hover?: { color?: string; textDecoration?: string };
}

export interface BreakpointValue {
	value: string;
	count: number;
}

export interface FrameworkDetection {
	name: string;
	confidence: "high" | "medium" | "low";
}

// ============================================================
// Main Entry Point
// ============================================================

/**
 * Extracts all design tokens from a webpage.
 *
 * Runs multiple extraction functions in parallel for efficiency,
 * then enriches button styles with hover state information.
 *
 * @param page - Playwright Page instance with a loaded webpage
 * @returns Complete design tokens object with all extracted values
 */
export async function extractDesignTokens(page: Page): Promise<DesignTokens> {
	// Run all extraction functions in parallel for performance
	const [
		colors,
		typography,
		spacing,
		borderRadius,
		borders,
		shadows,
		buttons,
		inputs,
		links,
		breakpoints,
		frameworks,
	] = await Promise.all([
		scanColorPalette(page),
		scanTypographyStyles(page),
		scanSpacingScale(page),
		scanBorderRadiusValues(page),
		scanBorderPatterns(page),
		scanBoxShadows(page),
		scanButtonStyles(page),
		scanInputStyles(page),
		scanLinkStyles(page),
		scanMediaQueryBreakpoints(page),
		detectCSSFrameworks(page),
	]);

	// Enrich button styles with hover state changes (samples up to 10 buttons)
	const buttonsWithHover = await captureButtonHoverStates(page, buttons);

	return {
		url: page.url(),
		extractedAt: new Date().toISOString(),
		colors,
		typography,
		spacing,
		borderRadius,
		borders,
		shadows,
		buttons: buttonsWithHover,
		inputs,
		links,
		breakpoints,
		frameworks,
	};
}

// ============================================================
// Color Palette Extraction
// ============================================================

/**
 * Scans all elements to build a color palette.
 *
 * Extracts colors from:
 * - CSS custom properties (--var-name) on :root
 * - Computed backgroundColor, color, and borderColor of all elements
 *
 * Uses semantic scoring (logo/brand = 5, primary/cta = 4, button = 3, etc.)
 * to determine color importance. Applies perceptual deduplication using
 * RGB Euclidean distance (delta-E < 15) to merge visually similar colors.
 */
async function scanColorPalette(page: Page): Promise<ColorPalette> {
	return page.evaluate(() => {
		const colorMap = new Map<string, { count: number; score: number }>();
		const cssVariables: Record<string, string> = {};

		// Calculate semantic importance score based on element context
		const calculateSemanticScore = (el: Element): number => {
			const ctx = [
				el.className || "",
				el.id || "",
				el.getAttribute("data-cta") || "",
				el.tagName,
			]
				.join(" ")
				.toLowerCase();

			// Score by semantic importance: higher = more likely a brand color
			if (ctx.includes("logo") || ctx.includes("brand")) return 5;
			if (ctx.includes("primary") || ctx.includes("cta")) return 4;
			if (ctx.includes("button") || ctx.includes("btn")) return 3;
			if (ctx.includes("link") || ctx.includes("header")) return 2;
			if (ctx.includes("nav")) return 1;
			return 0;
		};

		// Convert any CSS color value to normalized hex format using canvas
		const normalizeToHex = (color: string): string | null => {
			if (!color || color === "transparent" || color === "rgba(0, 0, 0, 0)")
				return null;
			const canvas = document.createElement("canvas");
			canvas.width = canvas.height = 1;
			const ctx = canvas.getContext("2d");
			if (!ctx) return null;
			ctx.fillStyle = color;
			ctx.fillRect(0, 0, 1, 1);
			const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
			if (a === 0) return null;
			return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
		};

		// Convert hex color to RGB string format
		const convertHexToRgb = (hex: string): string => {
			const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
			if (!result) return hex;
			return `rgb(${parseInt(result[1], 16)}, ${parseInt(result[2], 16)}, ${parseInt(result[3], 16)})`;
		};

		// Calculate perceptual color distance using simplified RGB Euclidean distance
		const calculateColorDistance = (hex1: string, hex2: string): number => {
			const parse = (h: string) => {
				const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(h);
				return m
					? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)]
					: [0, 0, 0];
			};
			const [r1, g1, b1] = parse(hex1);
			const [r2, g2, b2] = parse(hex2);
			return Math.sqrt((r1 - r2) ** 2 + (g1 - g2) ** 2 + (b1 - b2) ** 2);
		};

		// Extract CSS custom properties from :root element
		const rootStyles = getComputedStyle(document.documentElement);
		for (let i = 0; i < rootStyles.length; i++) {
			const prop = rootStyles[i];
			if (prop.startsWith("--")) {
				const value = rootStyles.getPropertyValue(prop).trim();
				const hex = normalizeToHex(value);
				if (hex) {
					cssVariables[prop] = hex;
				}
			}
		}

		// Scan all elements and extract colors from computed styles
		const elements = document.querySelectorAll("*");
		elements.forEach((el) => {
			const computed = getComputedStyle(el);
			const colorsToCheck = [
				computed.backgroundColor,
				computed.color,
				computed.borderColor,
			];
			const score = calculateSemanticScore(el);

			colorsToCheck.forEach((color) => {
				const hex = normalizeToHex(color);
				// Exclude pure white/black as they're typically not brand colors
				if (hex && hex !== "#ffffff" && hex !== "#000000") {
					const existing = colorMap.get(hex) || { count: 0, score: 0 };
					colorMap.set(hex, {
						count: existing.count + 1,
						score: Math.max(existing.score, score),
					});
				}
			});
		});

		// Sort by usage frequency and filter out rarely used colors
		const colorArray = Array.from(colorMap.entries())
			.map(([hex, data]) => ({
				hex,
				rgb: convertHexToRgb(hex),
				count: data.count,
				score: data.score,
			}))
			.filter((c) => c.count >= 2) // Require at least 2 uses
			.sort((a, b) => b.count - a.count);

		// Remove perceptually similar colors (distance < 15 is visually similar)
		const deduplicated: typeof colorArray = [];
		for (const color of colorArray) {
			const isTooSimilar = deduplicated.some(
				(existing) => calculateColorDistance(existing.hex, color.hex) < 15,
			);
			if (!isTooSimilar) {
				deduplicated.push(color);
			}
		}

		// Return top 30 colors with confidence based on semantic score
		const palette = deduplicated.slice(0, 30).map((c) => ({
			hex: c.hex,
			rgb: c.rgb,
			count: c.count,
			confidence: (c.score > 3 ? "high" : c.score > 1 ? "medium" : "low") as
				| "high"
				| "medium"
				| "low",
		}));

		return { palette, cssVariables };
	});
}

// ============================================================
// Typography Style Extraction
// ============================================================

/**
 * Scans semantic text elements to extract typography styles.
 *
 * Analyzes headings (h1-h6), paragraphs, buttons, and links to capture:
 * - Font family (primary font from font stack)
 * - Font size in pixels
 * - Font weight (100-900)
 * - Line height ratio
 *
 * Also detects font sources (Google Fonts, Adobe Fonts/Typekit, variable fonts).
 */
async function scanTypographyStyles(page: Page): Promise<TypographyResult> {
	return page.evaluate(() => {
		const typographyMap = new Map<string, TypographyStyle>();
		const sources: FontSources = {
			googleFonts: [],
			adobeFonts: false,
			variableFonts: false,
		};

		// Detect Google Fonts from link elements
		document
			.querySelectorAll(
				'link[href*="fonts.googleapis.com"], link[href*="fonts.gstatic.com"]',
			)
			.forEach((link) => {
				const href = (link as HTMLLinkElement).href;
				const matches = href.match(/family=([^&:%]+)/g) || [];
				matches.forEach((m) => {
					const name = decodeURIComponent(
						m.replace("family=", "").split(":")[0],
					).replace(/\+/g, " ");
					if (!sources.googleFonts.includes(name)) {
						sources.googleFonts.push(name);
					}
					// Variable fonts use axis notation (wght, ital, etc.)
					if (href.includes("wght") || href.includes("ital")) {
						sources.variableFonts = true;
					}
				});
			});

		// Detect Adobe Fonts (Typekit)
		if (
			document.querySelector(
				'link[href*="typekit.net"], script[src*="use.typekit.net"]',
			)
		) {
			sources.adobeFonts = true;
		}

		// Determine semantic context for a text element
		const determineTextContext = (el: Element): string => {
			const tag = el.tagName.toLowerCase();
			if (tag.match(/^h[1-6]$/)) return `heading-${tag[1]}`;
			if (tag === "button" || el.getAttribute("role") === "button")
				return "button";
			if (tag === "a") return "link";
			if (el.classList.contains("caption") || el.classList.contains("small"))
				return "caption";
			if (tag === "p") return "body";
			return "text";
		};

		// Target semantic text elements for analysis
		const selectors = [
			"h1",
			"h2",
			"h3",
			"h4",
			"h5",
			"h6",
			"p",
			"button",
			"a",
			".text-lg",
			".text-xl",
			".text-sm",
			".caption",
			".title",
			".subtitle",
		];

		const elements = document.querySelectorAll(selectors.join(", "));

		// Extract typography properties from each element
		elements.forEach((el) => {
			const computed = getComputedStyle(el);
			// Get primary font family (first in the stack, without quotes)
			const family = computed.fontFamily
				.split(",")[0]
				.replace(/['"]/g, "")
				.trim();
			const size = computed.fontSize;
			const weight = parseInt(computed.fontWeight, 10) || 400;
			// Calculate line height as ratio (or keep "normal")
			const lineHeight =
				computed.lineHeight === "normal"
					? "normal"
					: (
							parseFloat(computed.lineHeight) / parseFloat(computed.fontSize)
						).toFixed(2);

			// Deduplicate by family|size|weight signature
			const key = `${family}|${size}|${weight}`;
			if (!typographyMap.has(key)) {
				typographyMap.set(key, {
					context: determineTextContext(el),
					family,
					size,
					weight,
					lineHeight,
				});
			}
		});

		// Sort by font size (largest first) and limit to 20 styles
		const styles = Array.from(typographyMap.values())
			.sort((a, b) => parseFloat(b.size) - parseFloat(a.size))
			.slice(0, 20);

		return { styles, sources };
	});
}

// ============================================================
// Spacing Scale Extraction
// ============================================================

/**
 * Analyzes margin and padding values to detect the spacing scale.
 *
 * Collects vertical spacing values (marginTop, marginBottom, paddingTop, paddingBottom)
 * and identifies common values used across the page. Attempts to detect if the
 * design follows an 8px or 4px grid system.
 */
async function scanSpacingScale(page: Page): Promise<SpacingScale> {
	return page.evaluate(() => {
		const spacingUsageCount = new Map<number, number>();

		// Collect vertical spacing values from all elements
		document.querySelectorAll("*").forEach((el) => {
			const computed = getComputedStyle(el);
			const spacingValues = [
				computed.marginTop,
				computed.marginBottom,
				computed.paddingTop,
				computed.paddingBottom,
			];

			spacingValues.forEach((value) => {
				const px = parseFloat(value);
				// Only track reasonable spacing values (0-200px range)
				if (px > 0 && px < 200) {
					spacingUsageCount.set(px, (spacingUsageCount.get(px) || 0) + 1);
				}
			});
		});

		// Filter to commonly used values and sort ascending
		const sortedSpacing = Array.from(spacingUsageCount.entries())
			.filter(([, count]) => count >= 3) // Require at least 3 uses
			.sort((a, b) => a[0] - b[0])
			.slice(0, 15);

		// Detect if spacing follows 4px/8px grid system
		const pixelValues = sortedSpacing.map(([px]) => px);
		const followsGridSystem = pixelValues.every(
			(v) => v % 8 === 0 || v % 4 === 0,
		);
		const detectedScale = followsGridSystem ? "8px" : "custom";

		return {
			scale: detectedScale,
			values: sortedSpacing.map(([px, count]) => ({
				px: `${px}px`,
				rem: `${(px / 16).toFixed(2)}rem`,
				count,
			})),
		};
	});
}

// ============================================================
// Border Radius Extraction
// ============================================================

/**
 * Extracts border-radius values and tracks which element types use them.
 *
 * Groups radius values by their CSS value and records which UI component
 * types (button, card, input, badge, modal, image) use each radius.
 * This helps identify design patterns like "buttons use 4px, cards use 8px".
 */
async function scanBorderRadiusValues(
	page: Page,
): Promise<BorderRadiusValue[]> {
	return page.evaluate(() => {
		const radiusUsageMap = new Map<
			string,
			{ count: number; elements: Set<string> }
		>();

		// Classify element into UI component type based on class/role
		const classifyElementType = (el: Element): string => {
			const tag = el.tagName.toLowerCase();
			const role = el.getAttribute("role");
			const classes = Array.from(el.classList);

			if (role) return role;
			if (classes.some((c) => c.includes("button") || c.includes("btn")))
				return "button";
			if (classes.some((c) => c.includes("card"))) return "card";
			if (classes.some((c) => c.includes("input") || c.includes("field")))
				return "input";
			if (
				classes.some(
					(c) => c.includes("badge") || c.includes("tag") || c.includes("chip"),
				)
			)
				return "badge";
			if (classes.some((c) => c.includes("modal") || c.includes("dialog")))
				return "modal";
			if (
				classes.some(
					(c) =>
						c.includes("image") || c.includes("img") || c.includes("avatar"),
				)
			)
				return "image";
			return tag;
		};

		// Scan all elements for border-radius values
		document.querySelectorAll("*").forEach((el) => {
			const computed = getComputedStyle(el);
			const radius = computed.borderRadius;

			if (radius && radius !== "0px") {
				if (!radiusUsageMap.has(radius)) {
					radiusUsageMap.set(radius, { count: 0, elements: new Set() });
				}
				const data = radiusUsageMap.get(radius)!;
				data.count++;
				data.elements.add(classifyElementType(el));
			}
		});

		// Return top 15 most used radius values with element context
		return Array.from(radiusUsageMap.entries())
			.filter(([, data]) => data.count >= 2)
			.sort((a, b) => b[1].count - a[1].count)
			.slice(0, 15)
			.map(([value, data]) => ({
				value,
				count: data.count,
				elements: Array.from(data.elements).slice(0, 5),
				confidence: (data.count > 10
					? "high"
					: data.count > 3
						? "medium"
						: "low") as "high" | "medium" | "low",
			}));
	});
}

// ============================================================
// Box Shadow Extraction
// ============================================================

/**
 * Collects box-shadow values used across the page.
 *
 * Identifies elevation/shadow patterns commonly used for cards, modals,
 * dropdowns, and other elevated UI components. Returns the full CSS
 * box-shadow value for each unique shadow found.
 */
async function scanBoxShadows(page: Page): Promise<ShadowValue[]> {
	return page.evaluate(() => {
		const shadowUsageCount = new Map<string, number>();

		document.querySelectorAll("*").forEach((el) => {
			const computed = getComputedStyle(el);
			const shadow = computed.boxShadow;

			if (shadow && shadow !== "none") {
				shadowUsageCount.set(shadow, (shadowUsageCount.get(shadow) || 0) + 1);
			}
		});

		// Return top 10 most used shadows
		return Array.from(shadowUsageCount.entries())
			.filter(([, count]) => count >= 2)
			.sort((a, b) => b[1] - a[1])
			.slice(0, 10)
			.map(([value, count]) => ({
				value,
				count,
				confidence: (count > 10 ? "high" : count > 3 ? "medium" : "low") as
					| "high"
					| "medium"
					| "low",
			}));
	});
}

// ============================================================
// Border Pattern Extraction
// ============================================================

/**
 * Extracts border patterns (width + style + color combinations).
 *
 * Identifies consistent border treatments used across the design system,
 * such as "1px solid #e5e7eb" for dividers or "2px solid #3b82f6" for
 * focused inputs. Tracks which UI component types use each pattern.
 */
async function scanBorderPatterns(page: Page): Promise<BorderPattern[]> {
	return page.evaluate(() => {
		const borderPatternMap = new Map<
			string,
			{
				width: string;
				style: string;
				color: string;
				count: number;
				elements: Set<string>;
			}
		>();

		// Classify element into UI component type
		const classifyElementType = (el: Element): string => {
			const tag = el.tagName.toLowerCase();
			const role = el.getAttribute("role");
			const classes = Array.from(el.classList);

			if (role) return role;
			if (classes.some((c) => c.includes("button") || c.includes("btn")))
				return "button";
			if (classes.some((c) => c.includes("card"))) return "card";
			if (classes.some((c) => c.includes("input") || c.includes("field")))
				return "input";
			if (classes.some((c) => c.includes("modal") || c.includes("dialog")))
				return "modal";
			return tag;
		};

		// Extract the first color value from multi-value border-color
		const parseFirstColorValue = (colorValue: string): string | null => {
			if (
				!colorValue ||
				colorValue === "rgba(0, 0, 0, 0)" ||
				colorValue === "transparent"
			)
				return null;
			const match = colorValue.match(
				/(#[0-9a-f]{3,8}|rgba?\([^)]+\)|hsla?\([^)]+\))/i,
			);
			return match ? match[1] : colorValue;
		};

		// Scan all elements for visible borders
		document.querySelectorAll("*").forEach((el) => {
			const computed = getComputedStyle(el);
			const borderWidth = computed.borderWidth;
			const borderStyle = computed.borderStyle;
			const borderColor = computed.borderColor;

			// Only process elements with visible borders
			if (
				borderWidth &&
				borderWidth !== "0px" &&
				borderStyle &&
				borderStyle !== "none"
			) {
				const color = parseFirstColorValue(borderColor);
				if (color) {
					const patternKey = `${borderWidth}|${borderStyle}|${color}`;

					if (!borderPatternMap.has(patternKey)) {
						borderPatternMap.set(patternKey, {
							width: borderWidth,
							style: borderStyle,
							color,
							count: 0,
							elements: new Set(),
						});
					}

					const data = borderPatternMap.get(patternKey)!;
					data.count++;
					data.elements.add(classifyElementType(el));
				}
			}
		});

		// Return top 10 most common border patterns
		return Array.from(borderPatternMap.values())
			.filter((data) => data.count >= 2)
			.sort((a, b) => b.count - a.count)
			.slice(0, 10)
			.map((data) => ({
				width: data.width,
				style: data.style,
				color: data.color,
				count: data.count,
				elements: Array.from(data.elements).slice(0, 5),
				confidence: (data.count > 10
					? "high"
					: data.count > 3
						? "medium"
						: "low") as "high" | "medium" | "low",
			}));
	});
}

// ============================================================
// Button Style Extraction
// ============================================================

/**
 * Extracts button component styles from the page.
 *
 * Analyzes visible button elements to capture their visual properties
 * including background, text color, padding, border-radius, border, and
 * typography. Deduplicates by visual appearance to identify distinct
 * button variants (primary, secondary, ghost, etc.).
 */
async function scanButtonStyles(page: Page): Promise<ButtonStyle[]> {
	return page.evaluate(() => {
		const buttonVariants = new Map<string, ButtonStyle>();

		// Select all button-like elements
		const buttons = document.querySelectorAll(
			'button, [role="button"], .btn, .button, input[type="submit"], input[type="button"]',
		);

		buttons.forEach((el) => {
			const computed = getComputedStyle(el);
			const rect = el.getBoundingClientRect();

			// Skip invisible or hidden buttons
			if (rect.width === 0 || rect.height === 0) return;
			if (computed.display === "none" || computed.visibility === "hidden")
				return;

			const styleProperties: Record<string, string> = {
				bg: computed.backgroundColor,
				color: computed.color,
				padding: `${computed.paddingTop} ${computed.paddingRight}`,
				radius: computed.borderRadius,
				border: computed.border,
				fontSize: computed.fontSize,
				fontWeight: computed.fontWeight,
			};

			// Deduplicate by visual appearance (bg + color + radius)
			const visualSignature = `${styleProperties.bg}|${styleProperties.color}|${styleProperties.radius}`;
			if (!buttonVariants.has(visualSignature)) {
				buttonVariants.set(visualSignature, { default: styleProperties });
			}
		});

		// Return up to 5 distinct button variants
		return Array.from(buttonVariants.values()).slice(0, 5);
	});
}

// ============================================================
// Input Field Style Extraction
// ============================================================

/**
 * Extracts form input field styles from the page.
 *
 * Analyzes text inputs, email inputs, password fields, textareas, and
 * select elements to capture their visual styling. Identifies distinct
 * input variants used in the design system.
 */
async function scanInputStyles(page: Page): Promise<InputStyle[]> {
	return page.evaluate(() => {
		const inputVariants = new Map<string, InputStyle>();

		// Select all form input elements
		const inputs = document.querySelectorAll(
			'input[type="text"], input[type="email"], input[type="password"], input[type="search"], textarea, select',
		);

		inputs.forEach((el) => {
			const computed = getComputedStyle(el);
			const rect = el.getBoundingClientRect();

			// Skip invisible inputs
			if (rect.width === 0 || rect.height === 0) return;

			const styleProperties: Record<string, string> = {
				bg: computed.backgroundColor,
				color: computed.color,
				border: computed.border,
				radius: computed.borderRadius,
				padding: `${computed.paddingTop} ${computed.paddingRight}`,
				fontSize: computed.fontSize,
			};

			// Deduplicate by visual appearance
			const visualSignature = `${styleProperties.border}|${styleProperties.radius}|${styleProperties.bg}`;
			if (!inputVariants.has(visualSignature)) {
				inputVariants.set(visualSignature, { default: styleProperties });
			}
		});

		// Return up to 3 distinct input variants
		return Array.from(inputVariants.values()).slice(0, 3);
	});
}

// ============================================================
// Link Style Extraction
// ============================================================

/**
 * Extracts hyperlink styles from the page.
 *
 * Analyzes anchor elements to capture link color and text-decoration.
 * Filters out default browser link styling to identify custom link
 * treatments used in the design system.
 */
async function scanLinkStyles(page: Page): Promise<LinkStyle[]> {
	return page.evaluate(() => {
		const linkVariants = new Map<string, LinkStyle>();

		const links = document.querySelectorAll("a");

		links.forEach((el) => {
			const computed = getComputedStyle(el);
			const color = computed.color;
			const textDecoration =
				computed.textDecorationLine || computed.textDecoration;

			// Skip default browser link color (unvisited blue)
			if (color === "rgb(0, 0, 238)") return;

			// Deduplicate by color + decoration
			const visualSignature = `${color}|${textDecoration}`;
			if (!linkVariants.has(visualSignature)) {
				linkVariants.set(visualSignature, { color, textDecoration });
			}
		});

		// Return up to 5 distinct link styles
		return Array.from(linkVariants.values()).slice(0, 5);
	});
}

// ============================================================
// Media Query Breakpoint Extraction
// ============================================================

/**
 * Extracts responsive breakpoints from CSS media queries.
 *
 * Parses all accessible stylesheets to find @media rules and extracts
 * pixel-based breakpoint values. This helps identify the responsive
 * breakpoint system (e.g., 640px, 768px, 1024px, 1280px for Tailwind).
 *
 * Note: Cross-origin stylesheets are skipped due to CORS restrictions.
 */
async function scanMediaQueryBreakpoints(
	page: Page,
): Promise<BreakpointValue[]> {
	return page.evaluate(() => {
		const breakpointUsageCount = new Map<string, number>();

		// Parse all accessible stylesheets for @media rules
		Array.from(document.styleSheets).forEach((sheet) => {
			try {
				const rules = sheet.cssRules || sheet.rules;
				if (!rules) return;

				Array.from(rules).forEach((rule) => {
					if (rule instanceof CSSMediaRule) {
						// Extract pixel values from media query conditions
						const pixelMatches = rule.conditionText.match(/(\d+)px/g);
						if (pixelMatches) {
							pixelMatches.forEach((breakpoint) => {
								breakpointUsageCount.set(
									breakpoint,
									(breakpointUsageCount.get(breakpoint) || 0) + 1,
								);
							});
						}
					}
				});
			} catch {
				// Cross-origin stylesheet - CORS prevents access
			}
		});

		// Sort by pixel value ascending and return top 10
		return Array.from(breakpointUsageCount.entries())
			.sort((a, b) => parseInt(a[0], 10) - parseInt(b[0], 10))
			.slice(0, 10)
			.map(([value, count]) => ({ value, count }));
	});
}

// ============================================================
// CSS Framework Detection
// ============================================================

/**
 * Detects CSS frameworks and UI libraries used on the page.
 *
 * Uses a multi-evidence approach to identify frameworks with high confidence:
 * - Tailwind CSS: Arbitrary values (top-[117px]), responsive modifiers (sm:, lg:)
 * - Bootstrap: Grid system (.container, .row, .col-*), button variants
 * - Material UI: Mui* class prefixes
 * - Chakra UI: chakra-* class prefixes
 * - Ant Design: ant-* class prefixes
 * - Radix UI: data-radix-* attributes
 * - shadcn/ui: Radix + Tailwind combination
 * - Shopify Polaris: Polaris-* class prefixes
 *
 * Requires multiple evidence types to avoid false positives.
 */
async function detectCSSFrameworks(page: Page): Promise<FrameworkDetection[]> {
	return page.evaluate(() => {
		const detectedFrameworks: FrameworkDetection[] = [];
		const pageHTML = document.documentElement.outerHTML;

		// Count elements matching a selector
		const countElements = (selector: string): number => {
			try {
				return document.querySelectorAll(selector).length;
			} catch {
				return 0;
			}
		};

		// Check if a resource (stylesheet/script) matching pattern exists
		const hasResourceMatching = (pattern: RegExp): boolean => {
			const resources = Array.from(
				document.querySelectorAll("link[href], script[src]"),
			);
			return resources.some((el) => {
				const href = (el as HTMLLinkElement).href || "";
				const src = (el as HTMLScriptElement).src || "";
				return pattern.test(href) || pattern.test(src);
			});
		};

		// --- Tailwind CSS Detection ---
		// Requires multiple evidence types to avoid false positives
		const tailwindEvidence: string[] = [];

		// Arbitrary values are nearly unique to Tailwind (e.g., top-[117px], w-[200px])
		if (/\b\w+-\[[^\]]+\]/.test(pageHTML)) {
			tailwindEvidence.push("arbitrary values");
		}

		// Responsive/state modifiers (sm:flex, lg:hidden, hover:bg-blue-500)
		if (
			/(sm|md|lg|xl|2xl|dark|hover|focus|group-hover):[a-z]/i.test(pageHTML)
		) {
			tailwindEvidence.push("responsive modifiers");
		}

		// CDN or build file reference
		if (hasResourceMatching(/tailwindcss|tailwind\.css|cdn\.tailwindcss/)) {
			tailwindEvidence.push("stylesheet");
		}

		if (tailwindEvidence.length >= 2) {
			detectedFrameworks.push({ name: "Tailwind CSS", confidence: "high" });
		}

		// --- Bootstrap Detection ---
		const bootstrapEvidence: string[] = [];
		const hasBootstrapGrid =
			countElements(".container, .container-fluid") > 0 &&
			countElements(".row") > 0 &&
			countElements('[class*="col-"]') > 0;

		if (hasBootstrapGrid) {
			bootstrapEvidence.push("grid system");
		}

		// Bootstrap button variant classes
		if (/\bbtn-primary\b|\bbtn-secondary\b|\bbtn-success\b/.test(pageHTML)) {
			bootstrapEvidence.push("button variants");
		}

		if (
			hasResourceMatching(
				/bootstrap\.min\.css|bootstrap\.css|getbootstrap\.com/,
			)
		) {
			bootstrapEvidence.push("stylesheet");
		}

		if (bootstrapEvidence.length >= 2) {
			detectedFrameworks.push({ name: "Bootstrap", confidence: "high" });
		}

		// --- Material UI (MUI) Detection ---
		const muiElementCount = countElements(
			'[class*="MuiBox-"], [class*="MuiButton-"], [class*="MuiTypography-"]',
		);
		if (muiElementCount > 3) {
			detectedFrameworks.push({
				name: "Material UI",
				confidence: muiElementCount > 10 ? "high" : "medium",
			});
		}

		// --- Chakra UI Detection ---
		const chakraElementCount = countElements('[class*="chakra-"]');
		if (chakraElementCount > 3) {
			detectedFrameworks.push({
				name: "Chakra UI",
				confidence: chakraElementCount > 10 ? "high" : "medium",
			});
		}

		// --- Ant Design Detection ---
		// Use word boundary selectors to avoid matching "merchant-" etc.
		const antElementCount = countElements('[class^="ant-"], [class*=" ant-"]');
		if (antElementCount > 3) {
			detectedFrameworks.push({
				name: "Ant Design",
				confidence: antElementCount > 10 ? "high" : "medium",
			});
		}

		// --- Radix UI Detection ---
		// Radix uses data attributes for headless components
		const radixElementCount = countElements(
			"[data-radix-], [data-radix-collection-item]",
		);
		if (radixElementCount > 3) {
			detectedFrameworks.push({
				name: "Radix UI",
				confidence: radixElementCount > 10 ? "high" : "medium",
			});
		}

		// --- shadcn/ui Detection ---
		// shadcn/ui = Radix primitives + Tailwind styling
		const hasRadix = detectedFrameworks.some((f) => f.name === "Radix UI");
		const hasTailwind = detectedFrameworks.some(
			(f) => f.name === "Tailwind CSS",
		);
		if (hasRadix && hasTailwind) {
			detectedFrameworks.push({ name: "shadcn/ui", confidence: "high" });
		}

		// --- Shopify Polaris Detection ---
		const polarisElementCount = countElements('[class*="Polaris-"]');
		if (polarisElementCount > 2) {
			detectedFrameworks.push({ name: "Shopify Polaris", confidence: "high" });
		}

		return detectedFrameworks;
	});
}

// ============================================================
// Button Hover State Capture
// ============================================================

/**
 * Captures hover state style changes for buttons.
 *
 * Samples up to 10 visible buttons on the page by:
 * 1. Recording the default computed styles (bg, color, border)
 * 2. Triggering a hover event on the element
 * 3. Waiting for CSS transitions (150ms)
 * 4. Comparing before/after styles to detect changes
 *
 * Matches hover changes back to the extracted button variants by
 * their visual signature (background + text color).
 */
async function captureButtonHoverStates(
	page: Page,
	buttons: ButtonStyle[],
): Promise<ButtonStyle[]> {
	// Select all button-like elements
	const buttonElements = await page.$$(
		'button, [role="button"], .btn, .button, input[type="submit"]',
	);

	// Sample up to 10 buttons to avoid excessive interaction
	const maxSamples = Math.min(10, buttonElements.length);

	for (let i = 0; i < maxSamples; i++) {
		const element = buttonElements[i];
		if (!element) continue;

		try {
			// Capture default state (before hover)
			const defaultState = await element.evaluate((el) => {
				const rect = el.getBoundingClientRect();
				const computed = getComputedStyle(el);

				// Skip invisible elements
				const isVisible =
					rect.width > 0 &&
					rect.height > 0 &&
					computed.display !== "none" &&
					computed.visibility !== "hidden" &&
					computed.opacity !== "0";

				if (!isVisible) return null;

				return {
					bg: computed.backgroundColor,
					color: computed.color,
					border: computed.border,
				};
			});

			if (!defaultState) continue;

			// Trigger hover interaction
			await element.hover({ timeout: 1000 });
			// Wait for CSS transition to complete
			await new Promise((resolve) => setTimeout(resolve, 150));

			// Capture hover state (after hover)
			const hoverState = await element.evaluate((el) => {
				const computed = getComputedStyle(el);
				return {
					bg: computed.backgroundColor,
					color: computed.color,
					border: computed.border,
				};
			});

			// Detect which properties changed on hover
			const bgChanged = defaultState.bg !== hoverState.bg;
			const colorChanged = defaultState.color !== hoverState.color;
			const borderChanged = defaultState.border !== hoverState.border;

			// If any style changed, match to extracted button variant
			if (bgChanged || colorChanged || borderChanged) {
				const matchingVariant = buttons.find(
					(btn) =>
						btn.default.bg === defaultState.bg &&
						btn.default.color === defaultState.color,
				);

				if (matchingVariant) {
					matchingVariant.hover = {};
					if (bgChanged) matchingVariant.hover.bg = hoverState.bg;
					if (colorChanged) matchingVariant.hover.color = hoverState.color;
					if (borderChanged) matchingVariant.hover.border = hoverState.border;
				}
			}
		} catch {
			// Element not interactable (hidden, off-screen, etc.) - skip
		}
	}

	return buttons;
}
