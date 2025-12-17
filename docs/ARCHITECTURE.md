# Architecture

This document describes the technical architecture of the Claude Code Browser Skill.

## System Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                        Claude Code                               │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │                    Browser Skill                           │  │
│  │  (.claude/skills/browser-automation/SKILL.md)             │  │
│  └───────────────────────────────────────────────────────────┘  │
│                              │                                   │
│                              ▼                                   │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │                    CLI Tool (browser)                      │  │
│  │  (src/cli.ts)                                              │  │
│  └───────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
                               │
                               ▼
┌─────────────────────────────────────────────────────────────────┐
│                         Stagehand                                │
│  ┌─────────────────┐  ┌─────────────────┐  ┌─────────────────┐  │
│  │   AI Actions    │  │   Extraction    │  │   Observation   │  │
│  │   (act/click)   │  │   (extract)     │  │   (observe)     │  │
│  └─────────────────┘  └─────────────────┘  └─────────────────┘  │
│                              │                                   │
│                    Uses Claude Haiku for                         │
│                    element identification                        │
└─────────────────────────────────────────────────────────────────┘
                               │
                               ▼
┌─────────────────────────────────────────────────────────────────┐
│                      Playwright Core                             │
│  ┌─────────────────┐  ┌─────────────────┐  ┌─────────────────┐  │
│  │  Browser Mgmt   │  │  Page Control   │  │  CDP Session    │  │
│  └─────────────────┘  └─────────────────┘  └─────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
                               │
                               ▼
┌─────────────────────────────────────────────────────────────────┐
│                    Chrome (Port 9222)                            │
│  ┌─────────────────┐  ┌─────────────────┐  ┌─────────────────┐  │
│  │  Remote Debug   │  │  User Profile   │  │  DevTools       │  │
│  │  Protocol       │  │  (.chrome-      │  │  (Network,      │  │
│  │                 │  │   profile/)     │  │   Console)      │  │
│  └─────────────────┘  └─────────────────┘  └─────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
```

## Core Components

### 1. CLI Tool (`src/cli.ts`)

The main entry point for browser commands. Responsibilities:

- **Browser Lifecycle Management** - Launches Chrome, maintains connections, handles cleanup
- **Command Routing** - Parses CLI arguments and routes to appropriate handlers
- **Stagehand Integration** - Initializes and manages Stagehand instance
- **CDP Integration** - Maintains Chrome DevTools Protocol session for DevTools features
- **Screenshot Capture** - Takes and resizes screenshots after actions

Key patterns:
- Dual Page Architecture: Maintains both Stagehand Page (for AI operations) and Playwright Page (for CDP operations) pointing to the same tab
- Browser Reconnection: Saves endpoint to `.browser-endpoint` for reconnecting across CLI invocations
- Singleton Pattern: Reuses browser instance within same process

### 2. Browser Utilities (`src/browser-utils.ts`)

Chrome discovery and profile management:

- **`findLocalChrome()`** - Locates Chrome installation on macOS, Windows, Linux
- **`getChromeUserDataDir()`** - Finds Chrome's default profile directory
- **`prepareChromeProfile()`** - Copies essential session data (cookies, localStorage) to `.chrome-profile/`
- **`takeScreenshot()`** - Captures and resizes screenshots via CDP

### 3. Stealth Configuration (`src/stealth.ts`)

Anti-bot detection measures:

- **Navigator Spoofing** - Patches `navigator.webdriver`, `navigator.platform`, etc.
- **Chrome Runtime** - Adds `window.chrome` object to appear as real Chrome
- **Viewport Settings** - Uses common 1920x1080 resolution
- **User Agent** - Platform-appropriate user agent strings

### 4. Design Extractor (`src/design-extractor.ts`)

Extracts design tokens from web pages:

- **Colors** - Palette extraction with semantic scoring and perceptual deduplication
- **Typography** - Font families, sizes, weights, line heights
- **Spacing** - Margin/padding scale detection (4px/8px grid)
- **Components** - Button, input, link styles with hover states
- **Framework Detection** - Identifies Tailwind, Bootstrap, MUI, etc.

### 5. Interactive Agent (`agent-browse.ts`)

Multi-turn conversational interface using Claude Agent SDK:

- Streaming input/output for real-time conversation
- Tool result visualization
- Automatic browser cleanup on exit

## Data Flow

### Command Execution Flow

```
1. User/Claude invokes: browser act "click login"
                              │
2. CLI parses command ────────┤
                              │
3. initBrowser() called ──────┤
   - Check for cached instance
   - Try reconnect via .browser-endpoint
   - Launch new Chrome if needed
   - Initialize Stagehand
   - Create CDP session
                              │
4. Execute command ───────────┤
   - stagehand.act("click login")
   - Stagehand uses Claude Haiku to find element
   - Playwright executes click
                              │
5. Capture screenshot ────────┤
   - CDP Page.captureScreenshot
   - Resize if > 2000x2000
   - Save to agent/browser_screenshots/
                              │
6. Return JSON result ────────┘
   {
     "success": true,
     "message": "...",
     "screenshot": "/path/to/screenshot.png"
   }
```

### Browser State Persistence

```
First CLI invocation:
  1. Launch Chrome with --remote-debugging-port=9222
  2. Save endpoint URL to .browser-endpoint
  3. Copy session data to .chrome-profile/

Subsequent invocations:
  1. Read .browser-endpoint
  2. Connect via chromium.connectOverCDP()
  3. Reuse existing browser instance

On `browser close`:
  1. Detach CDP session
  2. Close Playwright connection
  3. Close Stagehand (terminates Chrome)
  4. Delete .browser-endpoint
```

## File Locations

| File/Directory | Purpose |
|----------------|---------|
| `.chrome-profile/` | Persistent Chrome profile with cookies/sessions |
| `.browser-endpoint` | CDP endpoint URL for reconnection |
| `.devtools-network.json` | Captured network requests |
| `.devtools-console.json` | Captured console messages |
| `agent/browser_screenshots/` | Screenshot output directory |
| `agent/downloads/` | File download directory |

## Security Considerations

### API Key Handling
- API key read from `ANTHROPIC_API_KEY` environment variable or `.env` file
- Never logged or exposed in output

### Browser Profile
- Session data (cookies, localStorage) persisted in `.chrome-profile/`
- Contains login sessions - treat as sensitive
- Delete with `rm -rf .chrome-profile` to reset

### Network Access
- Browser has full network access
- Can access localhost and internal networks
- No request filtering or sandboxing

### Downloads
- Files automatically downloaded to `agent/downloads/`
- No file type restrictions
- Verify downloaded file integrity before use

## Dependencies

| Package | Purpose |
|---------|---------|
| `@browserbasehq/stagehand` | AI browser automation framework |
| `playwright-core` | Browser automation primitives |
| `@anthropic-ai/claude-agent-sdk` | Interactive agent mode |
| `sharp` | Image resizing for screenshots |
| `zod` | Schema validation for data extraction |
| `dotenv` | Environment variable loading |

## Extension Points

### Adding New Commands

1. Add handler function in `src/cli.ts`
2. Add case in `main()` switch statement
3. Update SKILL.md documentation
4. Update REFERENCE.md with technical details

### Modifying Stealth Behavior

Edit `src/stealth.ts`:
- `STEALTH_CHROME_ARGS` - Chrome launch arguments
- `getStealthInitScript()` - JavaScript injection script
- `STEALTH_VIEWPORT` - Default viewport size

### Adding Design Token Extractors

Add functions in `src/design-extractor.ts`:
- Follow the `scan*()` naming convention
- Use `page.evaluate()` for DOM access
- Add to `extractDesignTokens()` Promise.all array
