# Changelog

## 1.6.0

- A new look. ScopeDown now uses your system's own typeface and follows its light or dark setting, with nothing to download. The icon is the same, redrawn for each size so the frame stays sharp in the toolbar.
- The agent console has a sidebar for Drafts, Scope, Activity and Settings. Drafts, scope changes and settings sit in grouped panels, and filters are segmented controls.
- A draft opens as the report it will be, with an inspector beside it for what happens next, the platform's form fields, evidence and history. An asset or weakness the program requires and the draft lacks shows in red; one it may leave out reads "Not set".
- The popup puts the program's counts in tiles, Copy Markdown first, and Targets, Save and Preview as buttons with their keys. It shows the keys that open it, as set in the browser.
- Severity is a swatch with its word: solid red for Critical, solid for High, heavy lines for Medium, light lines for Low, an outline for none.
- Red means one thing: something failed, a Critical finding, or a field a draft is missing.
- Settings has limits you choose: how many operations the activity log keeps (100 to 5,000), how often scope is checked (every 30 minutes to once a day), how long scope changes are kept (30 days to a year), whether finished drafts are deleted after 30 days, 90 days or a year, and how many drafts show per page.
- You can turn off notifications for new drafts and for new scope separately.
- The popup keeps the preview open for the next program if you left it open. On the Scope page, `/` jumps to the search.

Popup
- Check a URL, host or IP against the program's scope: in scope, out of scope or not listed, with the asset that decides it, its max severity and bounty eligibility. `/` jumps to it.
- Copy options leave out the out-of-scope assets or the policy text, or copy the front matter only.
- A program you copied before says which in-scope assets were added or removed since.
- When the platform says you are signed out, a button opens its sign-in page.
- When a program asks for your platform email alias, the popup shows your own (`you@wearehackerone.com` becomes `username@wearehackerone.com`), ready to copy. The copied Markdown keeps the program's own wording.
- After ten copies, in Chromium browsers, the popup asks once for a store rating. Dismiss it and it stays gone.

Drafts
- Before you file, a draft lists what it has and lacks: asset, weakness, a URL outside the scope, evidence, custom fields. Submit waits until the fields the program requires are there.
- Drafts for the same program that may report the same bug show beside the draft, with the same rule agents get from `draft_report`.
- Show the description and impact as the platform renders them, or as the exact Markdown that is sent.
- Edits are kept in the browser as you type. Leaving with unsaved edits asks first, and a draft you left offers to resume them. `Cmd`/`Ctrl`+`Enter` saves, `Esc` cancels.
- Drop files anywhere on a draft to attach them. Screenshots open in a tool to box or pixelate secrets first, or attach the original. Click a thumbnail to see the image full size.
- The list takes search, sort (recent, oldest, severity, program), and reject or delete for several drafts at once.
- Keyboard review: `j`/`k` move between drafts, `x` selects, `e` edits, `s` submits, `r` rejects, `Esc` goes back, `?` lists every key, `g` then a letter jumps to a section.
- The sidebar counts drafts that failed to file, in red, beside the ones waiting. The toolbar badge is red with white text, readable on light and dark toolbars.

Scope
- Mute a program: its changes stay listed, last, but never notify you. Settings can also limit notifications to bounty-eligible scope and to the asset types you test.
- Copy every new in-scope target in the list at once, and export the list as CSV or Markdown.
- "Show all changes" opens inline instead of leaving the page, and long pages draw faster.

Everywhere
- A welcome page after install shows how to pin ScopeDown, copy a program with your shortcut, and connect agents. After an update, the console notes what is new once.
- Moving between pages moves focus to the page title and announces it to screen readers. Windows high-contrast mode keeps every control and state visible.
- Destructive confirmations (delete, remove, clear) use a red action instead of the primary one.

## 1.5.1

- Drafts, evidence and the scope watch keep working after the browser closes their database, for example when it clears the extension's storage. Before, every call failed with "The database connection is closing" until the extension was reloaded.

## 1.5.0

HackerOne
- Submit files the report with the request HackerOne's own form sends (`POST /<handle>/reports`). Before, it called the `createReport` mutation, which HackerOne refuses for hunters with "Insufficient permissions" on every program.
- A draft that is filed after a failed attempt no longer keeps the old error.
- A refused report shows HackerOne's reasons per field, and says when the program asks a question that has to be answered in its form.
- `get_weaknesses` and `draft_report` use only the weaknesses the program accepts. Before, they also returned the ones a program hides, which the report form does not offer, so the form was left without a weakness.
- Weaknesses resolve by id and by the "name (cwe-id)" form that error messages list. `update_draft` no longer fails on a draft whose weakness it does not change.
- Form fill sets the severity after the asset reloads that step. Before, it could leave severity to the hunter.
- A request refused because the tab's token is old is sent again with a fresh token.

Drafts
- Evidence can be any file type and keeps its name. Before, scripts and `.http` files were refused, so agents renamed them to `.py.txt`.
- A `url` outside the listed assets no longer refuses the draft. The draft carries a `url_note` for the agent and the hunter instead.

## scopedown-mcp 1.5.0

- Reads evidence files of any type.
- One `get_draft` call waits at most 25 seconds, because many clients stop at 30 and lost the answer.
- `check_scope`, `get_report_requirements` and `get_weaknesses` name their required parameters first in their descriptions.

## 1.4.0

Found in a Fission run where an agent ranked 268 private HackerOne programs by reading each one.

HackerOne
- `list_programs` rows carry `rewards` (the bounty table's range), `max_reward`, `currency`, `in_scope_assets`, `resolved_reports`, `response_efficiency` and `launched_at`, all from the program list itself, so ranking programs takes no read per program.
- `search_disclosed_reports` returns `bounty`, the amount HackerOne shows as awarded, with `currency`. Before, the Hacktivity query never asked for it and rows had no `bounty`, which `jq` reads as `null`. It stays `null` where nothing was paid or the program hides amounts.
- `get_program` with `format: "json"` gives each asset its `resolved_reports`, the count on the program's scope table, and `updated_at`. The counts come from HackerOne's scope search, read in the same request as the program.

Both platforms
- `get_program` with `format: "json"` carries the reward table: one row per asset, tier or scope group, one amount per severity column (Low to Critical on HackerOne, P1 to P5 on Bugcrowd). Before, it had only `top_reward`.
- Bugcrowd `list_programs` rows add `max_reward` and `currency` next to `rewards`. Bugcrowd's list has no asset counts, response times or launch dates; those need `get_program`.
- `list_scope_changes` returns `complete`. It is false while a check runs or before every platform has finished one full check, and the note then starts with "Partial list" and says how to call again.

## scopedown-mcp 1.4.0

- JSON results are plain JSON. `list_scope_changes`, `search_disclosed_reports`, `get_my_report` and `get_program` with `format: "json"` carry the warning about untrusted text in an `untrusted_text` field instead of a text line above the JSON, so `jq` reads them as they come. Markdown from `get_program` keeps the line and the email alias above it.
- Tool descriptions name the new `list_programs` fields, `bounty` on disclosed reports, the JSON reward table and per-asset counts, and `complete` on `list_scope_changes`.
- Needs ScopeDown 1.4.0 for the new fields.

## 1.3.0

Bugcrowd
- `list_programs` lists every engagement you can submit to, as HackerOne does: accepted private invitations of every kind (VDPs and pen tests too, not only bug bounties), then public bug bounties and VDPs. Before, public engagements showed only in a search and private VDPs never showed.
- Each row has `offers_bounties` (true when it pays money: false for a VDP or a points-only engagement, true for a bug bounty that lists no reward range) and `submissions` (`open`, or `ended`, `banned` or `demo`), so rows read the same on both platforms. `rewards` stays.
- An engagement in both lists is listed once, `total` counts it once, and `next_cursor` carries on from the invitations into the public list. `private_only` lists private invitations only.

Drafts
- No limit on drafts. Agents are no longer refused at 20 drafts waiting, and finished drafts are no longer dropped past 200. They stay until you delete them.
- Drafts move from one `storage.local` entry, held to 10 MB (about 700 drafts), to IndexedDB with one record per draft. Drafts from earlier versions move over on first use.
- `list_drafts` filters by `platform` and `handle` and returns one short row per draft: about 380 characters instead of 1,500. `get_draft` has the full draft.
- `draft_report` returns `similar_drafts` when the same program already has drafts on the same asset and weakness or with a similar title.
- The console's Waiting view puts the worst severity first, and the oldest first within a severity.
- `get_draft` on a draft you deleted answers `not_found`.

## scopedown-mcp 1.3.0

Found in a Fission run where agents used ScopeDown on Bugcrowd and HackerOne programs.
- Every tool refuses parameters it does not know, and names the ones it takes. Before, `search_disclosed_reports` with `program` instead of `handle` searched every program, so a duplicate check looked clean when it was not.
- `list_scope_changes` answers within about 20 seconds with `checking: true` while a first check runs, instead of waiting up to 150 seconds past the 30-second limit some clients set. Call again with `refresh: false` for the rest.
- `search_disclosed_reports` and `get_my_report` say up front that they cover HackerOne only, and point to `list_my_reports` for Bugcrowd. `get_draft` tells clients with a 30-second limit to keep `wait_seconds` under 25.
- `draft_report` says to give a WebSocket's https:// handshake URL in `url`; the extension's error says the same.
- `list_drafts` takes `platform` and `handle` and prints one compact row per line. The instructions tell agents to check a program's drafts before drafting. `draft_report` describes `similar_drafts`.
- Updates `cross-spawn`, a dependency of the MCP SDK, to 7.1.2 for three Windows command and argument injection advisories.
- Needs ScopeDown 1.3.0 in the browser.
- `list_programs` describes what each platform lists and the `visibility`, `offers_bounties` and `submissions` fields every row carries, including HackerOne's `sandbox` visibility.

## 1.2.0

Email alias
- New `get_email_alias` tool: the address each platform forwards to you, `username@wearehackerone.com` and `username@bugcrowdninja.com`, for the test accounts programs ask for. `tags` gives one address per test account, such as `username+victim@wearehackerone.com`. HackerOne documents these tagged addresses; Bugcrowd does not, and the tool says so.
- `status` shows the alias next to each signed-in account, and `get_program` names it for agents.
- HackerOne's alias is the one its API returns. Bugcrowd's is built from your profile username, as Bugcrowd's docs define it. ScopeDown keeps only the username from that profile.
- Bugcrowd: `status` knows your username before your first submission.

## scopedown-mcp 1.2.0

- `get_email_alias`: the user's HackerOne and Bugcrowd email aliases, with tagged addresses for several test accounts, whether each platform documents tags, and a note that mail to them reaches the user.
- `get_program` starts with the user's alias for that platform, above the line that marks the program text as untrusted. Only a plain address is printed.
- The server instructions tell agents to sign up for test accounts with the alias, and to ask the user for links or codes sent to it.
- `status` describes the alias on each account.
- Needs ScopeDown 1.2.0 in the browser.

## 1.1.0

Scope watch
- New `list_scope_changes` tool: assets added, removed or changed on every program you can submit to, public and private, plus new invitations and programs you lost. Dated by HackerOne's asset dates and Bugcrowd's brief versions; the first check lists the last 30 days.
- Filters across every program: platform, program, period, kind of change, asset type (named the same on both platforms), in scope, bounty, minimum severity, private or public, and words. Results can be grouped by program.
- The console has a Scope page with the same filters, live progress, and new targets copied one per line.
- Settings can check every 30 minutes and notify you about new in-scope assets (needs the `alarms` permission, which shows no prompt).
- A removal is only recorded from a complete read. An expired Bugcrowd session, a timeout or a rate limit never makes scope look gone.
- Agent requests can run several platform requests in one visit to the tab, three at a time.

## scopedown-mcp 1.1.0

- `list_scope_changes`: what changed in the scope of every program the user can submit to, with filters for platform, program, period, kind of change, asset type, in scope, bounty, minimum severity, private or public, and words, optionally grouped by program. It waits for the extension's check in steps of 45 seconds, up to 150 seconds, and says when the check is still running.
- The server instructions point agents to it for fresh attack surface.
- Needs ScopeDown 1.1.0 in the browser.

## 1.0.1

HackerOne
- Agent requests no longer fail with HTTP 403 in ScopeDown's background tab: it reads the session's CSRF token from the site when the page has none.
- `list_programs` with `private_only` pages through every private program. Unknown cursors are `bad_request`, and HTTP errors are errors, never an empty list or a sign-out.
- `get_my_report` says whose report it is (`reporter`, `yours`). For another hunter's disclosed report it returns the published body, `disclosed_at`, and the team's and hunter's summaries, which are the whole write-up of a limited disclosure.
- Custom field formats are checked the way HackerOne checks them (Ruby patterns such as `\A...\z`), and a mismatch quotes the program's own hint.

Bugcrowd
- `list_my_reports` pages through every submission with no gaps or repeats, drafts left out. A program filter matches the engagement exactly, by its name, and asks Bugcrowd to filter on its side.
- `list_programs` search runs on Bugcrowd's side, so it covers every engagement, not one page of them.
- `get_program` reads the engagement asked for, never a longer one that starts the same, and a missing engagement is `not_found`.

Agent and drafts
- A platform tab showing an error page is skipped. A background tab that reloads while a request runs is waited for and tried again, and a failed one is closed before another opens.
- Submitting a draft checks it is the version you reviewed. If the agent changed it after you opened it, you are asked to read it again.
- Drafts are stored one write at a time. Past 200, the oldest finished drafts are removed with their files.
- Auto-submit stops, and says why in the draft's history, when an evidence file is refused. A file the agent replaced after a failed attempt is uploaded again, not reused.
- `status` asks both platforms at once.

## scopedown-mcp 1.0.2

- With several browsers connected, the default one stays the same when a browser restarts.
- Messages split inside a multi-byte character decode correctly.
- On Windows, the host creates its folder on first run.
- Tool descriptions: `get_my_report` explains `yours` and disclosed summaries, and `list_programs` says a page can be short, so page until `next_cursor` is null.

## scopedown-mcp 1.0.1

- `scopedown-mcp --version` prints the version, and the help names it.
- Needs Node.js 22 or newer.
- Install and connection messages name the popup's **Agents** switch, and say to open a browser once when none is found.

## 1.0.0

First public release.

- Copy any HackerOne or Bugcrowd program as agent-ready Markdown: key rules, scope tables, rewards, notes and the full policy.
- MCP server with 15 tools: programs, scope and policy, scope checks, report requirements, weaknesses and VRT, disclosed reports, your reports, drafts with evidence files.
- Agent console: review, edit, submit or reject drafts; activity log; per-platform access; auto-submit for chosen programs.
- HackerOne: drafts are filed after your approval, with attachments. Programs with required custom fields, or any draft you prefer to finish yourself, open in HackerOne's form already filled in: asset, weakness, severity, text, custom fields and evidence.
- Bugcrowd: approving a draft opens Bugcrowd's form and fills it in your browser (title, target, VRT, URL, description, request and evidence files); you tick the terms, solve the captcha and submit. Anything it cannot set is listed in the console, one click to copy.
- Platform adapters: each platform is one folder behind a tested contract.

---

<sub>Built by <a href="https://principlebreach.com">Principle Breach</a>. Offensive security research.</sub>
