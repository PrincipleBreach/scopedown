# ScopeDown

Browser extension (Chrome, Brave, Edge, Firefox; Manifest V3) plus an MCP server that gives AI agents a hunter's HackerOne and Bugcrowd access through the hunter's own browser.

## Commands

- `npm test`: extension tests (`node --test test/`).
- `npm run lint`: builds the store manifests and runs Mozilla's validator on the Firefox build (warnings fail).
- `npm run icons`: draw `icons/icon-*.png` from ScopeDown's own SVGs in `icons/` (needs `rsvg-convert`).
- `npm run brand` / `npm run brand:check`: copy the Principle Breach lockup and README banner from the private `principle-breach-branding` (beside `oss/` in the Principle Breach folder, or `BRAND=<path>`); `:check` fails when a copy differs. CI cannot run it.
- `npm run build`: store zips in `dist/`.
- `cd mcp && npm test`: bridge and MCP server tests.

## Layout

- `src/platforms/<id>/`: one adapter per platform (`program.js`, `agent.js`, `page.js`, `index.js`); `src/platforms/index.js` is the registry and documents the contract. The extension point for new platforms.
- `src/agent/`: platform-neutral agent layer: `ops.js` (the only operations agents can run), `drafts.js` (validation, approval, filing, resume), `runner.js` (runs functions in a platform tab, rate limit, cache), `scope.js` (scope checker), `similar.js` (which drafts may report the same bug, for agents and the console), `files.js` (evidence), `bridge.js` (native messaging), `store.js`.
- `src/welcome.*`: the page opened on install. `src/whats-new.js`: the lines the console shows once after an update; rewrite them for each release, or leave the list empty to show nothing.
- `src/ui/redact.js`, `src/ui/lightbox.js`: covering secrets in screenshots before they are attached, and viewing attached images.
- `src/render.js`, `src/markdown.js`: program to Markdown.
- `src/popup.*`, `src/console.*`, `src/ui/`, `src/base.css`: the interface. `src/base.css` holds every token and primitive. `icons/scopedown*.svg` is the icon (the Chrome Web Store has the same drawing; keep them in step), with its own 16 and 32 px drawings on the pixel grid; `icons/brand/` and `.github/readme-*.png` are Principle Breach's files, copied by `npm run brand`, never edited here.
- `mcp/`: `scopedown-mcp` (stdio MCP server, native messaging host, installer).
- `ARCHITECTURE.md`: processes, security model, protocol, filing.

## Conventions

- Agents reach fixed operations only; the extension validates every parameter again.
- Nothing is filed without the user except on auto-submit programs.
- No `innerHTML`; untrusted text becomes text nodes. Links are http(s) only.
- Page functions passed to `chrome.scripting.executeScript` are self-contained.
- Platform names only under `src/platforms`.
- Design: ScopeDown's own, quiet and native, not Principle Breach's design system. From the company it takes only the severity scale (`src/ui/severity.js`) and the lockup that signs the console. Don't bring in its tokens, typefaces, arrows or layouts.
- Color: black, white and one family of grays, both themes written out in `src/base.css`; nothing else names a color. Red is the one signal: a failure (`.badge[data-tone=bad]`, `.status[data-tone=bad]`), the Critical swatch, a field a draft is missing (`.blank`). Never a button, link, heading or focus ring.
- Type: the system font (San Francisco on macOS, Segoe UI on Windows); nothing is bundled. `ui-monospace` only for what is copied exactly: assets, handles, header values, ids, commands, code. Titles semibold or bold and tight; sentence case everywhere.
- Primitives in `src/base.css`: capsule buttons (`.btn`, `--primary`, `--plain`), grouped panels (`.panel`) with lists of `.item` rows, segmented controls (`.seg`), badges, system-style switches, `kbd` key caps, empty states (`.empty`). Corners 5 to 16px, a control always less round than its panel. Motion 100 to 220ms on one curve; nothing animates on arrival.
- Console layout: a sidebar and a content column (`console.html`); one page per section, a title and one line under it, a toolbar, then panels. The popup does one job first: the program, its counts, Copy Markdown.
- Limits the user sets (log size, check interval, how long things are kept, page size) live in `src/agent/limits.js` as fixed choices; `settings:preferences` refuses anything else. A new limit goes there, not as a constant in the module that uses it.
- Scope notification filters (`scopeNotify`: bounty only, asset types, muted programs) are validated by `cleanScopeNotify` in `limits.js`; they decide notifications only, never what the Scope page lists.
- Store screenshots, promo tiles and the README demo GIFs are made from the real pages by `scopedown-store/source/capture.sh` and `demo.sh` (see its README.txt); regenerate them after a visible change.
- Fixtures are public programs only.
