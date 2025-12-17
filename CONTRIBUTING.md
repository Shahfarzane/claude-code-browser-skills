# Contributing to Claude Code Browser Skill

Thank you for your interest in contributing! This document provides guidelines for contributing to this project.

## Code of Conduct

Please be respectful and constructive in all interactions. We're building something useful together.

## How to Contribute

### Reporting Bugs

If you find a bug, please open an issue with:

1. **Description** - Clear description of the bug
2. **Steps to Reproduce** - Minimal steps to reproduce the issue
3. **Expected Behavior** - What you expected to happen
4. **Actual Behavior** - What actually happened
5. **Environment** - OS, Node.js version, Chrome version
6. **Screenshots** - If applicable, add screenshots from `agent/browser_screenshots/`

### Requesting Features

For feature requests, please open an issue with:

1. **Use Case** - What problem are you trying to solve?
2. **Proposed Solution** - How do you envision this working?
3. **Alternatives** - Any alternative solutions you've considered

### Pull Requests

1. **Fork the repository** and create your branch from `main`
2. **Install dependencies**: `pnpm install`
3. **Make your changes** with clear, focused commits
4. **Test your changes**: Run the CLI commands manually to verify
5. **Update documentation** if needed
6. **Submit a pull request** with a clear description

## Development Setup

```bash
# Clone your fork
git clone https://github.com/YOUR_USERNAME/claude-code-browser-skill.git
cd claude-code-browser-skill

# Install dependencies
pnpm install

# Build TypeScript
pnpm build

# Link CLI for testing
npm link

# Set API key
export ANTHROPIC_API_KEY="your-key"

# Test your changes
browser navigate https://example.com
browser screenshot
browser close
```

## Project Structure

```
claude-code-browser-skill/
├── src/                      # TypeScript source files
│   ├── cli.ts               # Main CLI entry point
│   ├── browser-utils.ts     # Chrome utilities
│   ├── stealth.ts           # Anti-detection
│   └── design-extractor.ts  # Design token extraction
├── .claude/skills/          # Claude Code skill definitions
├── .claude-plugin/          # Plugin manifests
├── agent-browse.ts          # Interactive agent mode
└── docs/                    # Documentation
```

## Code Style

- **TypeScript** with strict mode enabled
- **ES Modules** (`"type": "module"`)
- Clear, descriptive variable names
- Comments for complex logic
- No unused imports or variables

## Commit Messages

Use clear, descriptive commit messages:

- `feat:` New features
- `fix:` Bug fixes
- `docs:` Documentation changes
- `refactor:` Code refactoring
- `chore:` Maintenance tasks

Examples:
```
feat: add support for multi-tab browsing
fix: handle timeout when page fails to load
docs: update README with new DevTools commands
```

## Testing

Currently, testing is done manually. When testing changes:

1. Build the project: `pnpm build`
2. Test the affected commands
3. Verify screenshots are captured correctly
4. Check JSON output is well-formed
5. Ensure browser closes cleanly

## Questions?

Feel free to open an issue for any questions about contributing.

## License

By contributing, you agree that your contributions will be licensed under the MIT License.
