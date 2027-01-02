<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/readme-black.png">
  <img alt="Principle Breach" src=".github/readme-paper.png" width="100%">
</picture>

# ScopeDown

ScopeDown turns a HackerOne or Bugcrowd program into one clean Markdown file for your AI agent, and connects your agents to the programs you can access, through your own logged-in browser. Agents read scope and policy, check targets, look for duplicates, and draft reports with evidence. You approve each report before it is filed.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/demo-dark.gif">
  <img alt="Checking api.github.com against GitHub's scope in the popup, copying the program, then reviewing an agent's draft in the console and submitting it" src=".github/demo-light.gif" width="100%">
</picture>

## Install

The Chrome Web Store listing is live and you can install extension from [here](https://chromewebstore.google.com/detail/scopedown/cmckgjmbejafmpngecmdbjilcjnhcagl?authuser=0&hl=en-GB), and the Firefox add-on comes next. Until they are live, install a release build:

- **Chrome, Brave, Edge and other Chromium browsers:** download `scopedown-<version>-chrome.zip` from the [latest release](https://github.com/PrincipleBreach/scopedown/releases/latest) and unzip it. Open `chrome://extensions`, turn on Developer mode, click **Load unpacked** and pick the folder.
- **Firefox 142 or later:** download `scopedown-<version>-firefox.zip`, open `about:debugging`, click **This Firefox**, then **Load Temporary Add-on** and pick the zip. Firefox removes temporary add-ons when it restarts.

Open a program page, click the ScopeDown icon (or press `Alt+Shift+S`), and press `Enter` to copy the Markdown.

### Connect agents

1. Open the browser at least once and sign in to HackerOne or Bugcrowd there.
2. Register the bridge with your browsers. For an unpacked Chromium build, add `--extension-id <id>` with the ID shown at `chrome://extensions`.

   ```bash
   npx @principlebreach/scopedown-mcp install
   ```

3. Click the ScopeDown icon and switch **Agents** on.
4. Add the server to your agent. Any MCP client can run `npx -y @principlebreach/scopedown-mcp` as a stdio server.

   ```bash
   claude mcp add scopedown -- npx -y @principlebreach/scopedown-mcp
   ```

`npx @principlebreach/scopedown-mcp doctor` shows which browsers are registered and connected.

## The popup

The program, its platform and visibility, in-scope and out-of-scope counts, the top reward, and the values the program makes you send (a required header, a test-account email). Click a value to copy it.

- **Scope check:** type a URL, host or IP to see whether the program lists it in scope, out of scope, or not at all, with the asset that decides it, its max severity and bounty eligibility.
- **Copy options:** leave out the out-of-scope assets or the policy text, or copy the front matter only. The choice is remembered.
- **Since last copy:** reopening a program you copied or saved before lists the in-scope assets added or removed since.
- **Signed out:** an error from the platform that means you are not signed in offers a button to sign in.

| Key | Action |
| --- | --- |
| `Enter` or `C` | Copy Markdown |
| `T` | Copy in-scope domains, URLs and IP ranges, one per line |
| `D` | Save as .md |
| `P` | Toggle the preview |
| `/` | Check a URL, host or IP |
| `Esc` | Clear the check, then close |

## The Markdown

YAML front matter; key rules quoted from the policy (required headers, test accounts, rate limits, automation limits); in-scope and out-of-scope tables; rewards; asset notes; and the program's own text, verbatim apart from lossless clean-up. A column with the same value on every row is stated once, and Bugcrowd scope is grouped by scope group with its rewards and notes.

## What agents can do

| Tool | HackerOne | Bugcrowd |
| --- | --- | --- |
| `status` | Accounts, permissions, platforms and their capabilities | Same |
| `get_email_alias` | Your `username@wearehackerone.com` alias, and `username+tag@` addresses for several test accounts | Your `username@bugcrowdninja.com` alias; Bugcrowd does not document `+tag` addresses |
| `list_programs` | Programs you can submit to, private invitations, search, paging; each says whether it pays and takes submissions, its reward range and top reward, assets in scope, resolved reports, response efficiency and launch date | Accepted private invitations of every kind, public bug bounties and VDPs, search, paging; the same fields up to the top reward |
| `get_program` | Scope and policy as Markdown or JSON, public or private; JSON has the reward table and each asset's resolved reports | Same, from the engagement brief; the reward table per scope group |
| `check_scope` | Verdict per host, URL, IP or CIDR | Same, including `{subdomain}` targets |
| `list_scope_changes` | Assets added, removed or changed on every program you can submit to, and new invitations, dated by HackerOne | Same, dated by the brief version that made the change |
| `get_report_requirements` | Required fields, the program's custom fields, assets, filing route | Required fields, targets, quota, filing route |
| `get_weaknesses` | The program's weaknesses (CWE) | VRT entries by full id with priority P1 to P5 |
| `search_disclosed_reports` | Hacktivity, with the bounty paid | Not available on Bugcrowd |
| `list_my_reports`, `get_my_report` | Your reports and their threads | Your submissions |
| `draft_report`, `update_draft`, `attach_file`, `remove_attachment` | Drafts with evidence, validated against the program | Same |
| `get_draft`, `list_drafts` | Outcome, waiting up to 10 minutes for your decision; drafts for one program, one short row each | Same |

### Fresh scope

New scope is where nobody has looked yet. ScopeDown checks every program you can submit to, public and private, and records what changed:

- **What:** assets added, removed, or changed (in scope, bounty eligibility, max severity, group, notes), new invitations and launches, and programs you lost.
- **When:** the platform's own date where it keeps one. HackerOne dates every asset; Bugcrowd dates every version of a brief. The first check already lists what the platforms added in the last 30 days.
- **How fast:** about 30 seconds for 750 HackerOne programs, a minute the first time. Bugcrowd allows one request a second: its first check takes about 10 minutes for 300 engagements, then public engagements are rechecked at most every 2 hours and private ones every check.
- **Where:** the console's **Scope** page groups changes by program with filters (kind, period, platform, asset type, private or public, in scope, bounty, search), copies new targets one per line for one program or all of them, and exports the list as CSV or Markdown. Agents get the same through `list_scope_changes`. Settings can check on a schedule (every 30 minutes to once a day) and notify you about new in-scope assets: only bounty-eligible ones, only the asset types you test, and never for programs you mute.

A removal is only recorded from a complete read, so a failed request or an expired session never makes scope look gone.

### How a report gets filed

1. The agent reads the program (`get_program`), checks its targets (`check_scope`), and looks for duplicates.
2. `get_report_requirements` tells it what this program needs: required fields, custom fields with their allowed values, in-scope assets, and the filing route.
3. `get_weaknesses` finds the weakness. On Bugcrowd the agent picks the most specific VRT entry; its priority becomes the draft's severity unless the agent sets one.
4. `draft_report` validates everything against the live program and puts the draft, with any evidence files, in the agent console. The badge counts drafts waiting.
5. You review it in the console. The draft shows what the program requires and it still lacks (Submit waits until it has them), other drafts for the same program that may report the same bug, and its text as the platform shows it or as the exact Markdown sent. Drop evidence files on the draft; screenshots open in a tool to box or pixelate secrets first. Unsaved edits are kept in the browser until you save or discard them. `?` lists the keyboard shortcuts (`j`/`k` to move, `e` edit, `s` submit, `r` reject), and the list takes search, sort, and reject or delete for several drafts at once. Then you either:
   - **Submit** (HackerOne, route `direct`): ScopeDown uploads the evidence and files the report as you, and the agent sees the report URL.
   - **Open in the platform's form**: always on Bugcrowd (its form has a captcha) and for HackerOne programs with required custom fields (route `platform_form`), and available on any HackerOne draft. ScopeDown opens the form and fills it in the new tab, then you check it and submit there. The platform keeps it as your draft until you do.
     - **Bugcrowd:** title, target, VRT, URL, description with the request, and evidence files. You also tick the terms and solve the captcha.
     - **HackerOne:** asset, weakness, severity, title, description, impact, the program's custom fields, and evidence files, with `{{attachment:name}}` turned into HackerOne's inline references.
     - The console shows what was filled and anything left to do by hand, lists every field in the platform's order (one click to copy), and marks the draft filed once the report shows up in your list.
   - **Reject** with a note the agent reads and can act on with `update_draft`.
6. Programs you put on the auto-submit list (meant for your own sandbox programs) skip step 5 on the `direct` route.

## Privacy and permissions

Nothing is sent to Principle Breach or anyone else: no analytics, no remote code, no AI calls. Requests go from your browser to the platform, with your session. Copying a program needs only `activeTab` and `scripting`; agent access asks for `nativeMessaging`, `notifications` and the two platform sites when you switch it on. `alarms` runs the scope check on the schedule you pick, only if you turn that on, and deletes finished drafts once a day if you set a limit for them. Details: [PRIVACY.md](PRIVACY.md). How it works and the security model: [ARCHITECTURE.md](ARCHITECTURE.md).

## Platforms

Each platform is one adapter under `src/platforms/<id>/` behind a tested contract, so adding YesWeHack or Intigriti does not touch shared code. See [CONTRIBUTING.md](CONTRIBUTING.md#add-a-platform).

Tested on Chrome and Brave on macOS. Firefox builds pass Mozilla's validator; Linux and Windows bridge installs are implemented but not yet tested.

## Development

Node 22 or later. `npm run build` also needs the `zip` command.

```bash
npm install && npm test && npm run lint
npm run build                   # dist/scopedown-<version>-chrome.zip and -firefox.zip
(cd mcp && npm install && npm test)
```

Loading your checkout in a browser and running an agent against local code: [CONTRIBUTING.md](CONTRIBUTING.md#local-development).

## License

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

<sub>Built by <a href="https://principlebreach.com">Principle Breach</a>. Offensive security research.</sub>
