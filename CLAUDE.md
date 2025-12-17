# CLAUDE.md

This file provides guidance to Claude Code when working with code in this repository.

## Project Overview

**Claude Code Browser Skill** - A browser automation skill that enables Claude Code to control Chrome using natural language via [Stagehand](https://github.com/browserbase/stagehand) (AI browser automation framework).

**Repository**: https://github.com/Shahfarzane/claude-code-browser-skill

## Commands

- `pnpm install` - Install dependencies (automatically builds TypeScript via postinstall)
- `pnpm build` - Compile TypeScript to `dist/`
- `pnpm run claude` - Run the interactive agent mode
- `browser <command>` - CLI tool for browser automation (after build + npm link)

### CLI Commands (src/cli.ts)

```bash
# Browser control
browser navigate <url>        # Navigate to URL
browser act "<action>"        # Perform natural language action
browser extract "<instruction>" ['{"field": "type"}']  # Extract structured data
browser observe "<query>"     # Discover elements on page
browser screenshot            # Take screenshot
browser design [url]          # Extract design tokens (colors, typography, spacing)
browser close                 # Close browser

# DevTools commands
browser network [filter]      # List network requests (optional filter)
browser network-get <id>      # Get full request details including body
browser console [filter]      # List console messages
browser eval "<javascript>"   # Execute JavaScript in page context
browser clear                 # Clear captured network/console data
```

## Architecture

**Entry Points:**
- `src/cli.ts` - CLI tool for browser commands, manages Chrome lifecycle
- `agent-browse.ts` - Interactive agent using Claude Agent SDK with multi-turn conversation

**Core Files:**
- `src/browser-utils.ts` - Chrome discovery, profile management, screenshot capture
- `src/stealth.ts` - Anti-bot detection configuration (Chrome args, navigator spoofing)
- `src/design-extractor.ts` - Design token extraction (colors, typography, spacing)
- `src/network-monitor.ts` - Network monitoring utilities

**Skill Definition:**
- `.claude/skills/browser-automation/SKILL.md` - Main skill instructions for Claude Code
- `.claude/skills/browser-automation/EXAMPLES.md` - Usage examples
- `.claude/skills/browser-automation/REFERENCE.md` - Technical reference
- `.claude/skills/browser-automation/setup.json` - Setup status tracking

**Plugin Configuration:**
- `.claude-plugin/plugin.json` - Plugin manifest for Claude Code
- `.claude-plugin/marketplace.json` - Marketplace manifest for distribution

**Browser State:**
- Chrome runs with remote debugging on port 9222
- Browser persists between CLI invocations (close explicitly with `browser close`)
- Chrome profile copied to `.chrome-profile/` on first run (preserves cookies/sessions)
- DevTools data persisted to `.devtools-network.json` and `.devtools-console.json`
- Browser endpoint stored in `.browser-endpoint` for reconnection

**Key Dependencies:**
- `@browserbasehq/stagehand` - AI browser automation (wraps Playwright)
- `@anthropic-ai/claude-agent-sdk` - For the interactive agent mode
- `playwright-core` - Browser automation primitives
- `sharp` - Screenshot resizing (max 2000x2000)
- `zod` - Schema validation for extract command

## Environment

Requires `ANTHROPIC_API_KEY` environment variable.

Requires Chrome/Chromium installed locally (not bundled).

## Development

```bash
# Install dependencies
pnpm install

# Build TypeScript
pnpm build

# Link CLI globally for testing
npm link

# Test CLI
browser navigate https://example.com
browser screenshot
browser close
```
