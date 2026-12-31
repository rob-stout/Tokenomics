# Mac screens and states the Windows app must cover

Taken from the Mac source at `windows-base-1`. Each row is a test screen (T06) unless `PARITY.md` drops it. The last section lists wording that needs a Windows version.

Prefixes: `V/` = Tokenomics/Views/, `O/` = Tokenomics/Views/Onboarding/, `S/` = Tokenomics/Views/Onboarding/Steps/, `C/` = Tokenomics/Services/Connectors/, `VM/` = Tokenomics/ViewModels/, `M/` = Tokenomics/Models/, `Svc/` = Tokenomics/Services/, `App` = Tokenomics/App/TokenomicsApp.swift, `W/` = TokenomicsWidgets/.
Everything is traced from source; nothing was built or run. Rows marked (rare) are reachable in code but need unusual conditions.

| ID | Screen | State | What triggers it | Source file:line |
|---|---|---|---|---|
| S01 | Menu bar icon | Two rings + "N%" | Shown provider has short and long windows | App:512-529 |
| S02 | Menu bar icon | Single thicker ring + "N%" | Shown provider has no long window (Cursor, paid Copilot, Grok Bot, ElevenLabs...) | App:519-524; V/MenuBarRingsView.swift:172-223 |
| S03 | Menu bar icon | Pace dot(s) on rings | Pace strictly between 0.01 and 0.99 | V/MenuBarRingsView.swift:149-164 |
| S04 | Menu bar icon | Full ring at 100% or over (fill clamped, no color change) | Utilization >= 100 | V/MenuBarRingsView.swift:166 |
| S05 | Menu bar icon | Empty rings + "0%" | Provider visible but no reading yet | App:531-548 |
| S06 | Menu bar icon | Empty rings, no percent | Nothing visible (none connected, or all hidden) | App:478-484 |
| S07 | Menu bar icon | Red warning triangle, no percent | Every visible provider needs action and none has usage | App:473-476; VM/UsageViewModel.swift:335-351 |
| S08 | Menu bar icon | Smart (highest usage) vs pinned provider | Display mode setting; a pin without usage falls back to Smart | App:551-558 |
| S09 | Menu bar icon | Tooltip with usage, or "Tokenomics" when there is none | Hover | App:492; VM/UsageViewModel.swift:410-428 |
| S10 | Popover | Onboarding launcher card, "Set up your providers" | Nothing connected and onboarding not completed | V/PopoverView.swift:75-81, 1306-1357 |
| S11 | Popover | Empty state, "Track your AI usage limits." + "Connect a Provider" | Onboarding done and nothing connected, or all providers hidden | V/LoginView.swift:8-47; V/PopoverView.swift:241-256, 377-383 |
| S12 | Popover home | Loading, "Loading usage data..." | First fetch with no cached usage | V/PopoverView.swift:469-470, 507-508, 899-907 |
| S13 | Popover home | Normal, two bars | Short + long window | V/PopoverView.swift:513-533 |
| S14 | Popover home | Normal, one bar | No long window | V/PopoverView.swift:515-521 |
| S15 | Popover home | Extra per-model bars ("<Model> Weekly") | Claude `weekly_scoped` limits, or extra windows from the extension | V/PopoverView.swift:536-545; Svc/ClaudeProvider.swift:237-250 |
| S16 | Popover home | Usage credits row, capped ("$2.15 of $40.00" form) or uncapped ("$2.15" form) | Web reading includes credits | V/PopoverView.swift:547-559, 603-608 |
| S17 | Popover home | "Extra Usage" bar, same colour as the others | Extra usage enabled, below 100% | V/PopoverView.swift:577-581, 631-659 |
| S18 | Popover home | "Extra Usage" bar, amount in red | Extra usage >= 100% | V/PopoverView.swift:631-659 |
| S19 | Popover home | "Credits Balance" row | Reading has a credits balance (code comment and usage tie this to Codex) | V/PopoverView.swift:583-596 |
| S20 | Popover home | Pace dot on bar, shown / hidden | Pace strictly between 0.01 and 0.99 / otherwise | V/UsageBarView.swift:94-100 |
| S21 | Popover home | Bar full at 100% or over (same fill color) | Utilization >= 100 | V/UsageBarView.swift:35 |
| S22 | Popover home | Reset line variants: "Resets in Xh Ym", "Resets in Xm", today/tomorrow/weekday/date, "Resetting now" | Time left in the window | M/Provider.swift:657-689 |
| S23 | Popover home | "Reset — refreshing…" | Reset time has passed, new reading pending | M/Provider.swift:618 |
| S24 | Popover home | Count text instead of reset line ("X / Y used"), some also " · resets in…" | Provider sets a sublabel override | M/Provider.swift:657-689; Svc/CopilotProvider.swift:297-311 |
| S25 | Popover home | Idle bar: "No active session", "No usage yet", "No recent Codex session" | Claude/Codex window without a reset, or an expired Codex file | Svc/ClaudeProvider.swift:203-206; Svc/CodexProvider.swift:252-278 |
| S26 | Popover home | Stale note, "Last read X ago" | Web reading older than its live window (15, 25 or 30 min by service; kept up to 48 h) | V/PopoverView.swift:613-621; Svc/WebCompanionProvider.swift:127-178 |
| S27 | Popover home | Estimated note (browser activity, or local Gemini CLI sessions) | Reading flagged estimated | V/PopoverView.swift:622-627 |
| S28 | Popover home | "Couldn't refresh · last read X ago" / "Couldn't refresh" over old numbers | Refresh fails while usage is cached | V/PopoverView.swift:570-575; VM/UsageViewModel.swift:452-456 |
| S29 | Popover home | Error: "Couldn't load usage data — check back in a few minutes" + "Check Now" | Rate limited, nothing cached | M/AppError.swift:49; V/PopoverView.swift:909-928 |
| S30 | Popover home | Error: "No network connection" | Offline, nothing cached | M/AppError.swift:51; V/PopoverView.swift:909-928 |
| S31 | Popover home | Error: "Couldn't read usage data" | Response could not be decoded | M/AppError.swift:53 |
| S32 | Popover home | Error: "Server error (<code>)" | Other HTTP error | M/AppError.swift:55 |
| S33 | Popover home | Error: "Something went wrong — try again" | Unknown error | M/AppError.swift:57 |
| S34 | Popover home | Keychain access, "Allow Access" | Claude Code signed in, app not allowed to read it | V/PopoverView.swift:677-741 |
| S35 | Popover home | Keychain access, "Waiting…" (disabled) | macOS dialog is up | V/PopoverView.swift:692 |
| S36 | Popover home | Keychain access, denied note | User denied or cancelled the dialog | V/PopoverView.swift:716-722 |
| S37 | Popover home | "<Name> authentication expired" + "Reconnect" | Token expired, sign-in services | V/PopoverView.swift:745-773 |
| S38 | Popover home | "<Name> API key no longer works" + "Update key" | Key rejected: Runway, Stability AI | V/PopoverView.swift:745-773 |
| S39 | Popover home | Gemini CLI unavailable, "Personal Google accounts no longer work with Gemini CLI" + "Choose your Gemini plan" | Personal Google login, plan unset or Free. If the plan was never set, S69 shows first | Svc/GeminiProvider.swift:55-57; V/PopoverView.swift:475, 497-500, 856-875 |
| S40 | Popover home | Grok Bot unavailable, "No Grok Bot plan on this Cursor account" | Signed in to Cursor, no Grok Bot period | Svc/GrokBotProvider.swift:22, 74; V/PopoverView.swift:856-875 |
| S41 | Popover home | Not signed in / not set up, "Set Up <tab>" | (rare) Group by Company OFF and the selected tab is a non-visible provider | V/PopoverView.swift:465-468, 815-850 |
| S42 | Popover home | Requirement: "Needs the browser extension" / "Needs Cursor" | (rare) Same as S41, for web services / Grok Bot | V/PopoverView.swift:792-813; M/ProviderRequirement.swift:15-38 |
| S43 | Popover header | Static plan badge | Single-pool tab with a plan label, not Gemini | V/PlanBadgeView.swift:11-32; V/PopoverView.swift:396-431 |
| S44 | Popover header | Tappable plan badge with hover | Gemini pools | V/PlanBadgeView.swift:11-32; V/PopoverView.swift:396-431 |
| S45 | Popover header | Share icon (bounces on hover), then system share picker | Click; anchored to the menu bar icon when opened from a widget | V/PopoverView.swift:433-456; App:443-459 |
| S46 | Popover tabs | No tab bar, divider only | One company/provider visible | V/PopoverView.swift:227-238, 361-372 |
| S47 | Popover tabs | 2-3 labelled tabs | 2-3 companies | V/BrandTabView.swift:42, 163-177 |
| S48 | Popover tabs | Icon-only, selected tab labelled, tooltip on others | 4+ companies | V/BrandTabView.swift:42, 163-177, 202 |
| S49 | Popover tabs | Scrolling with left/right edge fades | Tabs overflow (macOS 14: right fade only) | V/BrandTabView.swift:44-55, 92-117, 294-334 |
| S50 | Popover tabs | Tab lifted during reorder | Cmd-drag | V/BrandTabView.swift:183-191, 219-248 |
| S51 | Popover tabs | Per-service tabs: labelled up to 3, icon-only 4+, scroll above 6 | Group by Company OFF | V/ProviderTabView.swift:18-22, 111-136 |
| S52 | Popover home | Multi-pool tab: stacked sections, each with label + plan pill | ChatGPT, Gemini or Grok with two visible pools | V/PopoverView.swift:276-352 |
| S53 | Popover home | ChatGPT tab with the Codex section dropped | Codex has no recent session and ChatGPT has a reading | V/PopoverView.swift:322-331 |
| S54 | Tab: Claude | "5-Hour Window" + "7-Day Window", optional per-model bars and extra usage | Claude connected | Svc/ClaudeProvider.swift:203-217 |
| S55 | Tab: ChatGPT | ChatGPT and/or "Codex CLI" | Extension reading / Codex sign-in | M/Provider.swift:252-272; Svc/CodexProvider.swift:262-300 |
| S56 | Tab: Gemini | "Gemini (app)" and/or "Gemini CLI" (Tokens Today + Requests Today) | Extension reading / Gemini CLI sign-in | M/Provider.swift:252-272; Svc/GeminiProvider.swift:98-114 |
| S57 | Tab: GitHub Copilot, free | Chat + Completions bars | Free account | Svc/CopilotProvider.swift:183-246 |
| S58 | Tab: GitHub Copilot, paid | One bar, "AI Credits" or "Premium Requests"; sublabel is a used count, "Unlimited" or "N credits used" | Paid plan | Svc/CopilotProvider.swift:251-316 |
| S59 | Tab: GitHub Copilot, message only | "Subscription ended" / "Usage isn't available for this seat" at 0% | Ended plan / seat with no quota data | Svc/CopilotProvider.swift:142-181 |
| S60 | Tab: Cursor | "Weekly Usage", "Premium Requests" or "Included Usage" | Depends on Cursor plan data | Svc/CursorProvider.swift:229-298 |
| S61 | Tab: Grok | Grok (extension) and/or "Grok Bot" ("Weekly") | Extension reading / Cursor sign-in | M/Provider.swift:252-272; Svc/GrokBotProvider.swift:84-101 |
| S62 | Tab: Runway | "Credits", "N credits remaining" or "N remaining · ~Xd at current pace" | API key saved | Svc/RunwayProvider.swift:140-168 |
| S63 | Tab: Stability AI | "Credits", plan pill "N credits" | API key saved | Svc/StableDiffusionProvider.swift:150-160 |
| S64 | Tab: ElevenLabs | "Characters", "X / Y used" | Extension reading or a saved key | Svc/ElevenLabsProvider.swift:88-95, 173-183 |
| S65 | Tab: Midjourney, Leonardo, Suno, Udio | Extension-fed; window labels come from the extension, not this app | Extension reading | Svc/WebCompanionProvider.swift:23-25, 78-109 |
| S66 | Tab: Perplexity | As S65, plus optional extra bars | Extension reading | Svc/WebCompanionProvider.swift:104-107; V/PopoverView.swift:536-545 |
| S67 | Popover banner | New tool found: one, two, or "A and N more — not tracked yet." + "Add →" + X | 1+ connected and 1+ installed but not signed in | V/PopoverView.swift:167-173, 1255-1297 |
| S68 | Popover banner | Dismissed | X; returns after the popover closes | V/PopoverView.swift:158 |
| S69 | Gemini CLI plan picker | First time, "Choose your Gemini plan" / "Start Tracking" | Gemini CLI connected, plan never chosen | V/GeminiPlanSetupView.swift:21-73; V/PopoverView.swift:475-486 |
| S70 | Gemini CLI plan picker | Change, "Change Gemini plan" / "Update" / "Cancel" | Tap the badge, or the button in S39 | V/GeminiPlanSetupView.swift:21-73 |
| S71 | Gemini app plan picker | First time, "Save" (no Cancel) | Tap the badge, plan never chosen | V/GeminiConsumerPlanSetupView.swift:25-70; V/PopoverView.swift:487-496 |
| S72 | Gemini app plan picker | Change, "Update" / "Cancel" | Tap the badge, plan already chosen | V/GeminiConsumerPlanSetupView.swift:25-70 |
| S73 | Sync footer | "Not yet synced" | No sync yet | V/SyncFooterView.swift:22 |
| S74 | Sync footer | "Updated just now" / "Xm ago" / "Xh ago" | Age of last sync | V/SyncFooterView.swift:25-34 |
| S75 | Sync footer | Rate-limited tooltip | Showing old data after rate limiting | V/SyncFooterView.swift:43 |
| S76 | Sync footer | Refresh arrow turns once per refresh (no spin with Reduce Motion) | Refresh | V/SyncFooterView.swift:51-67 |
| S77 | Sync footer | Display mode control shown / hidden | More than one installed provider / otherwise | V/SyncFooterView.swift:70-76; V/PopoverView.swift:206 |
| S78 | Sync footer | Gear with blue dot | Update available | V/SyncFooterView.swift:82-99 |
| S79 | Sync footer | "Debug" button, grey / orange | Debug or pre-release build / demo mode on | V/SyncFooterView.swift:102-119 |
| S80 | Display mode menu | Smart selected (circle icon) | Default | V/DisplayModeMenuView.swift:9-78 |
| S81 | Display mode menu | Provider pinned (pin icon, checkmark on it) | Choose under "Pin Tracker:" | V/DisplayModeMenuView.swift:36-65 |
| S82 | Reset celebration | One provider, "X is ready again" | A window reached the alert threshold, then fell below half of it | V/ResetCelebrationView.swift:17-51; Svc/NotificationService.swift:59-73 |
| S83 | Reset celebration | Two, or three or more providers | Several resets since last open | Svc/NotificationService.swift:59-73 |
| S84 | Reset celebration | With confetti / without | Without when Reduce Motion is on | V/ResetCelebrationView.swift:47-49 |
| S85 | Reset celebration | Fade-out | "Let's go", or automatically after 4 s | V/PopoverView.swift:126-148 |
| S86 | System notification | Usage alert, "You may hit your limit soon." | Usage crosses the threshold | Svc/NotificationService.swift:331-355 |
| S87 | System notification | Limit alert, "You've hit your usage limit." | Usage reaches 100% | Svc/NotificationService.swift:342-344 |
| S88 | System notification | "<Name> <window> is ready again" | Reset after passing the threshold, alerts enabled | Svc/NotificationService.swift:250-267 |
| S89 | System notification | "Tokenomics Update Available" | Scheduled update found in the background | Svc/UpdaterService.swift:131-144 |
| S90 | Settings | Main list | Gear | V/PopoverView.swift:932-1217 |
| S91 | Settings | "Group by Company" on / off | Toggle | V/PopoverView.swift:1017 |
| S92 | Settings | "Launch at Login" on / off | Toggle | V/PopoverView.swift:1032-1049 |
| S93 | Settings | "Launch at Login" snaps back off, login settings open | macOS needs approval | V/PopoverView.swift:1032-1049; Svc/LaunchAtLoginService.swift:14-20 |
| S94 | Settings | Notifications subtitle: "No providers", "Off", "80% — All providers", "Custom" | Current alert setup | V/NotificationsView.swift:253-273 |
| S95 | Settings | "Check for Updates", enabled / disabled | Disabled while the updater can't check | V/PopoverView.swift:1123-1152 |
| S96 | Settings | "Update Available" + blue dot | Update pending | V/PopoverView.swift:1135-1141 |
| S97 | Settings | Hidden "Beta features" section | Option held when opening Settings | V/PopoverView.swift:1182-1184, 1226-1247 |
| S98 | Notifications | Provider rows, on (threshold 50-100, step 10) / off | Default / switch off | V/NotificationsView.swift:43-48, 162-211 |
| S99 | Notifications | Permission off, orange banner | OS notification permission denied | V/NotificationsView.swift:27-30, 129-147 |
| S100 | Notifications | "No providers connected." | Nothing connected | V/NotificationsView.swift:37-41 |
| S101 | Notifications | Alert window: Short / Long / Both | Segmented picker | V/NotificationsView.swift:64-73; Svc/SettingsService.swift:292-302 |
| S102 | Text size | Compact / Medium / Large selected | Tap a row | V/TextSizeView.swift:18-23, 75-95 |
| S225 | Color | Transparent / Full Color selected | Tap a row | V/ColorModeView.swift |
| S103 | Popover (all screens) | Width 360/400/450 (1-3 providers) or 400/440/490 (4+), larger text and icons | Text size + provider count | Svc/SettingsService.swift:24-41; V/PopoverView.swift:90 |
| S104 | How It Works | Static page | Settings row | V/HowItWorksView.swift:10-164 |
| S105 | About | Static page | Settings row | V/AboutView.swift:14-144 |
| S106 | AI Connections, list | "In your menu bar" + "More services" | Something connected | V/AIConnectionsView.swift:57-116 |
| S107 | AI Connections, list | "More services" only | Nothing connected | V/AIConnectionsView.swift:81-112 |
| S108 | AI Connections, list | Rows by company / by service | Group by Company on / off | V/AIConnectionsView.swift:119-179 |
| S109 | AI Connections, row | On, off (dimmed), or fix button instead of switch | Visible / hidden / needs attention | V/AIConnectionsView.swift:119-179 |
| S110 | AI Connections, row | Status: "Off", "2 connected · Plus", or a problem (not set up, not signed in, sign in again, keychain, extension, needs Cursor, unavailable reason) | Connection state | M/AIConnectionsLayout.swift:104-152 |
| S111 | AI Connections, row | Row at 40% opacity while dragging | Drag to reorder | V/AIConnectionsView.swift:167 |
| S112 | Company page | ChatGPT, Gemini, Grok: show switch + "Usage pools" | Open a two-pool company | V/AIConnectionsView.swift:287-322 |
| S113 | Company page | Pool row with switch / with fix | Pool connected / not | V/AIConnectionsView.swift:326-371 |
| S114 | Service page | Connected, source "Browser extension" or "On this Mac" | Open a connected service | V/AIConnectionsView.swift:228-283, 406 |
| S115 | Service page | Needs extension card, "Get the extension →" | Web service with no reading | V/AIConnectionsView.swift:239-241, 375-391 |
| S116 | Service page | Needs Cursor card, "Get Cursor →" | Grok Bot without Cursor sign-in | V/AIConnectionsView.swift:239-241, 375-391 |
| S117 | Service page | Fix: "Connect" | Not installed / not set up | V/AIConnectionsView.swift:588 |
| S118 | Service page | Fix: "Sign In" | Installed, not signed in | V/AIConnectionsView.swift:593 |
| S119 | Service page | Fix: "Reconnect" | Sign-in expired | V/AIConnectionsView.swift:598 |
| S120 | Service page | Fix: "Allow Access" / "Waiting…" | Keychain access needed / dialog up | V/AIConnectionsView.swift:604 |
| S121 | Service page | Denied note after "Allow Access" | User denied | V/AIConnectionsView.swift:647-649 |
| S122 | Service page | Unavailable: reason shown, switch stays | Gemini CLI or Grok Bot reason (S39, S40) | V/AIConnectionsView.swift:561 |
| S123 | Service page | Gemini plan segmented picker | Gemini services | V/AIConnectionsView.swift:260-262, 515-548 |
| S124 | Service page | "Disconnect" button | Runway, Stability AI, Copilot when connected | V/AIConnectionsView.swift:263-268, 627-638 |
| S125 | Onboarding: Welcome | "Track your AI usage." | First launch, or nothing connected | O/WelcomeView.swift:18-59 |
| S126 | Onboarding: Permissions | Initial | "Get Started" | S/PermissionsStep.swift:128-172 |
| S127 | Onboarding: Permissions | Requesting (button disabled) | macOS dialog up | S/PermissionsStep.swift:167 |
| S128 | Onboarding: Permissions | Denied: red card, "Open Keychain Access", "Skip for now", "Try again" | User denied | S/PermissionsStep.swift:154-168, 180-231 |
| S129 | Onboarding: Pick tools | Detected tools pre-checked with a note | Tools found | S/MultiSelectStep.swift:95-144, 194-202 |
| S130 | Onboarding: Pick tools | Nothing selected, button disabled | No detection / all unchecked | S/MultiSelectStep.swift:136 |
| S131 | Onboarding: Auto-connect | Probing: title only, "One moment…" | "Show me my setup plan" | S/AutoConnectStep.swift:88-131 |
| S132 | Onboarding: Auto-connect | Rows "Reading…" turning to "Connected" (staggered reveal under Reduce Motion) | Picked tools already signed in | S/AutoConnectStep.swift:139-159, 253 |
| S133 | Onboarding: Auto-connect | Done, more needed, "Continue" | Some tools remain | S/AutoConnectStep.swift:119-124, 285-289 |
| S134 | Onboarding: Auto-connect | All done, "Show my usage" | All picked tools connected | S/AutoConnectStep.swift:119-124, 285-289 |
| S135 | Onboarding: Setup plan | Not started, "Start setup" | Tools still need setup | S/SetupPlanStep.swift:29-36 |
| S136 | Onboarding: Setup plan | In progress, checks on finished steps, "Continue" | Back from a completed step | S/SetupPlanStep.swift:29-36 |
| S137 | Onboarding: Setup plan | All done, "Show my usage" | All steps complete | S/SetupPlanStep.swift:29-36 |
| S138 | Onboarding: Setup plan | Step cards: extension (with list), "Confirm…", "Set up…", "Grok Bot needs Cursor", "Paste your X API key" | Mix of tools and detection | S/SetupPlanStep.swift:113-127; Svc/PlanBuilder.swift:71-240 |
| S139 | Onboarding: Chooser | Reached from pick-tools, "← Back" | "Or set them up one at a time" | O/ProviderChooserView.swift:30-91, 318 |
| S140 | Onboarding: Chooser | Entry screen, "Start over" + "I'm all set — show my usage" | Returning user with something connected | O/ProviderChooserView.swift:323, 335; O/ConnectorContainer.swift:202-207 |
| S141 | Onboarding: Chooser | Row badges: "Connected", "Quick setup", "Guided setup"; requirement line | Per service | O/ProviderChooserView.swift:164-168, 241-258, 349-361 |
| S142 | Connector: stepper | Completed / active / upcoming / error segments; labels differ for Cursor, API key and extension flows | Progress | O/Components/OnboardingStepper.swift:98-118; C/CursorConnector.swift:80; C/APIKeyConnector.swift:56; C/BrowserExtensionConnector.swift:102 |
| S143 | Connector: checking | Checklist, rows installed / not installed | Claude, Codex, Gemini, Copilot | S/DetectStep.swift:78-115, 178-200 |
| S144 | Connector: checking | Plain spinner | Cursor, Grok Bot, API key, extension flows | S/DetectStep.swift:204-240 |
| S145 | Connector: sign-in prompt | "Sign in with Anthropic/OpenAI/Google/GitHub", "Connect Cursor", "Enter API key", "Connect" (Grok Bot) | Tools present, sign-in left (Cursor: app missing; API key: first screen) | V/ConnectorView.swift:592-614 |
| S146 | Connector: confirm install | Install Homebrew | Codex, Gemini or Copilot flow, no Homebrew | S/ConfirmInstallStep.swift:40-79; C/CodexConnector.swift:594-601 |
| S147 | Connector: confirm install | Install Node.js | Codex or Gemini, Homebrew but no Node | C/CodexConnector.swift:602-609; C/GeminiConnector.swift:709-716 |
| S148 | Connector: confirm install | Install Codex CLI / Gemini CLI / GitHub CLI / Claude Code | That tool is missing | C/CodexConnector.swift:610-617; C/GeminiConnector.swift:717-724; C/CopilotConnector.swift:542-549; C/ClaudeConnector.swift:590-602 |
| S149 | Connector: confirm install | Install Cursor (opens the website) | Cursor app missing; Grok Bot adds a lead line | C/CursorConnector.swift:231-237 |
| S150 | Connector: confirm sign-in | "Sign in to Cursor", "Open Cursor" (no command card) | Cursor installed, signed out | C/CursorConnector.swift:239-251 |
| S151 | Connector: allow keychain | "Allow keychain access", plain / with denied line | Claude Code signed in but unreadable / user denied | C/ClaudeConnector.swift:375-385 |
| S152 | Connector: extension install | "Install the browser extension", "Open Chrome Web Store" | Default browser Chrome, Brave, Arc or unknown | C/BrowserExtensionConnector.swift:224-234 |
| S153 | Connector: extension install | Same, "Open Edge Add-ons" | Default browser Edge | C/BrowserExtensionConnector.swift:224-234 |
| S154 | Connector: extension install | "Safari support is on the way", "See browser options" | Default browser Safari | C/BrowserExtensionConnector.swift:204-214 |
| S155 | Connector: extension install | "Use Chrome, Edge, Brave or Arc" | Default browser Firefox / Mozilla build | C/BrowserExtensionConnector.swift:215-223 |
| S156 | Connector: extension waiting | "Connecting the extension", "Check now" | Store opened from S152 or S153 | S/AwaitExtensionView.swift:16-50; V/ConnectorView.swift:140-148 |
| S157 | Connector: API key | "Get your Stability / Runway API key" | "Enter API key" | C/APIKeyConnector.swift:205-218; V/ConnectorView.swift:161-173 |
| S158 | Connector: API key paste | Empty (save disabled) / filled / focused | After S157 | S/APIKeyPasteStep.swift:41-91 |
| S159 | Connector: API key paste | Checking spinner | "Save & connect" | S/APIKeyPasteStep.swift:85-91 |
| S160 | Connector: API key paste | "That key didn't work. Check it and try again." | Key rejected (401/403) | S/APIKeyPasteStep.swift:51-57; M/ProviderConnector.swift:295 |
| S161 | Connector: API key paste | "Couldn't reach X to check that key…" | Network or server failure | M/ProviderConnector.swift:296 |
| S162 | Connector: Claude sign-in preview | First sign-in | Claude Code installed, signed out | S/PreviewExternalStepsView.swift:46-121; C/ClaudeConnector.swift:616-634 |
| S163 | Connector: Claude sign-in preview | "Sign in to Claude Code again" | Session expired, or "Sign in again" from S151 | C/ClaudeConnector.swift:617-628 |
| S164 | Connector: Claude sign-in preview | Older version wording | Claude Code below 2.1.41 | C/ClaudeConnector.swift:607-615 |
| S165 | Connector: external sign-in | "Opening Terminal…" (disabled button) | "Open Terminal" tapped | C/ClaudeConnector.swift:139-143; S/AwaitExternalAuthView.swift:57-59, 109-114 |
| S166 | Connector: external sign-in | "Confirm login" with Terminal art and "Open Terminal again" | Terminal opened | C/ClaudeConnector.swift:160-164; S/AwaitExternalAuthView.swift:75-100, 116 |
| S167 | Connector: external sign-in | "Waiting for you to sign in to Cursor" (no Terminal art) | Cursor opened | C/CursorConnector.swift:253-261 |
| S168 | Connector: waiting for app | "Waiting for Cursor — we'll detect it…", "Check now" | cursor.com opened, app not there yet | V/ConnectorView.swift:267-268, 360-361 |
| S169 | Connector: installing | Dependency, "Installing…" | Node.js | V/ConnectorView.swift:269-270, 362-363 |
| S170 | Connector: installing in Terminal | "Follow the steps in Terminal…" | Homebrew | V/ConnectorView.swift:271-272, 364-365 |
| S171 | Connector: installing | Main tool, "Setting up…" | Claude Code, Codex, Gemini, gh | V/ConnectorView.swift:273-274, 366-367 |
| S172 | Connector: installing pill | "This can take a few minutes" / "Downloading" / "Almost there" | No progress number / early / late | V/ConnectorView.swift:524-553 |
| S173 | Connector: connecting | "Starting sign-in…" | Codex, Gemini or Copilot sign-in starting | V/ConnectorView.swift:275-276, 368-369 |
| S174 | Connector: browser confirm | "Open browser to sign in" | Gemini CLI asks before opening the browser | V/ConnectorView.swift:277-278; C/GeminiConnector.swift:153-158, 628-635 |
| S175 | Connector: browser waiting | "Waiting for you to approve in your browser…", "Reopen browser" | Codex, Gemini | V/ConnectorView.swift:279-287 |
| S176 | Connector: browser waiting | Device code row with copy | Copilot | V/ConnectorView.swift:280-284, 555-588 |
| S177 | Connector: done | Check, title, confetti (none under Reduce Motion) | Sign-in detected | V/ConnectorView.swift:37-41, 395-415 |
| S178 | Connector: done | Primary button "Continue Setup" / "Add another provider" / "Show my usage" | Plan / chooser / pre-targeted entry | O/ConnectorContainer.swift:456; VM/ConnectorViewModel.swift:191 |
| S179 | Connector: done | "The browser extension is connected." | First extension heartbeat | C/BrowserExtensionConnector.swift:109-111, 295-298 |
| S180 | Connector: failed | "Sign-in didn't complete. …" + "Try sign-in again" | CLI stopped or couldn't start, Terminal couldn't open, Copilot not on the account | V/ConnectorView.swift:421-479; M/ProviderConnector.swift:221-222; C/CopilotConnector.swift:493-497 |
| S181 | Connector: failed | "Setup couldn't finish…" + "Try setup again" | Install failed | M/ProviderConnector.swift:223-228 |
| S182 | Connector: timed out | "This is taking longer than expected…" + "Check again" | Checking 90 s; starting sign-in 3 min; browser/external sign-in/app 10 min; install 20 min; Terminal install 30 min | M/ProviderConnector.swift:229-232; VM/ConnectorViewModel.swift:472-495 |
| S183 | Connector: failed | "Tokenomics couldn't open that app…" + "Try again" | Cursor won't launch | M/ProviderConnector.swift:233-234; C/CursorConnector.swift:182 |
| S184 | Connector: failed | Service reason text + "Try again" | S39 (Gemini) or S40 (Grok Bot) reason found | C/GeminiConnector.swift:192-193, 550-553; C/CursorConnector.swift:145-146 |
| S185 | Connector: cancelled | "Homebrew install was cancelled…" + "Try install again" | (rare) Terminal launch error text says the user cancelled | M/ProviderConnector.swift:239-240; C/CodexConnector.swift:482-485 |
| S186 | Connector: failed | "Homebrew couldn't download…" + "Retry" | Network error installing Node.js or gh | M/ProviderConnector.swift:241-242; C/CodexConnector.swift:507-509 |
| S187 | Connector: failed | Needs permission to open Terminal: "Open System Settings" + "Try again" | Automation denied | M/ProviderConnector.swift:245-246; V/ConnectorView.swift:486 |
| S188 | Connector: failed | "X finished installing, but Tokenomics can't find it." + "Check again" | Install finished, tool not found | M/ProviderConnector.swift:247-248 |
| S189 | Connector: failed | "Tokenomics couldn't find X on this Mac." + "Install X" | "Already have it? Skip" but not found | M/ProviderConnector.swift:249-250 |
| S190 | Connector: failed | "Setup couldn't save a file it needs." + "Clear it and try again" | File permission error during install | M/ProviderConnector.swift:251-253; V/ConnectorView.swift:484 |
| S191 | Connector: cancelled by user | No screen of its own; returns to the previous screen | "Cancel" or Back | V/ConnectorView.swift:330-336 |
| S192 | Connector (debug) | "Force connect (debug)" button | Debug or pre-release build | V/ConnectorView.swift:51-63 |
| S193 | Uninstall window | Confirm: remove list + keep list | Settings, "Uninstall Tokenomics…" | V/UninstallView.swift:83-117; App:86 |
| S194 | Uninstall window | Working: "Uninstalling…", buttons disabled, 0-3 rows checked | "Uninstall" | V/UninstallView.swift:123-131, 169-174, 235-288 |
| S195 | Uninstall window | "Tokenomics is uninstalled." | Finished, app in Trash | V/UninstallView.swift:138-157 |
| S196 | Uninstall window | "Almost done." | App couldn't be moved to Trash (window reopens if it was closed) | V/UninstallView.swift:138-157; VM/UninstallViewModel.swift:168-178 |
| S197 | Debug menu | Main list | Debug or pre-release build | V/DebugMenuView.swift:27-202; V/PopoverView.swift:64 |
| S198 | Debug menu | Demo mode on / off | Toggle | V/DebugMenuView.swift:71 |
| S199 | Debug menu | Slam all to 0/50/90/100% | Preset buttons | V/DebugMenuView.swift:112-132 |
| S200 | Debug menu | Simulate signed out, per service | Toggles | V/DebugMenuView.swift:88-107 |
| S201 | Debug menu | Celebration preview, 1 or 3 providers; stays until tapped | Buttons | V/DebugMenuView.swift:137-161 |
| S202 | Widget, small | Two rings + percent + reset line | Provider has two windows | W/TokenomicsWidgetEntryView.swift:259-347 |
| S203 | Widget, small | Single ring | Provider has one window | W/TokenomicsWidgetEntryView.swift:259-347 |
| S204 | Widget, small | Pace dots | Pace in range | W/TokenomicsWidgetEntryView.swift:290-299, 319-328 |
| S205 | Widget, small | Reset line: "Resets in…", "Resets tomorrow/Mon", "Resetting now", or override ("No session") | Time left / idle | W/TokenomicsWidgetEntryView.swift:231-244 |
| S206 | Widget, small | Smart vs chosen provider | Edit Widget | W/TokenomicsWidgetEntryView.swift:183-224; W/WidgetIntent.swift:76-93 |
| S207 | Widget, small | "<Name> is hidden or not connected" | Chosen provider missing from data | W/TokenomicsWidgetEntryView.swift:250-251 |
| S208 | Widget, small | "Open Tokenomics to sync" | No data | W/TokenomicsWidgetEntryView.swift:252-253, 1042-1058 |
| S209 | Widget, medium | Grouped, 1-2 rows + share link | Group by Company on | W/TokenomicsWidgetEntryView.swift:453-491 |
| S210 | Widget, medium | Grouped, 3 rows | 3 pools | W/TokenomicsWidgetEntryView.swift:453-491 |
| S211 | Widget, medium | Grouped, "+N in app" | 4+ pools | W/TokenomicsWidgetEntryView.swift:476-481 |
| S212 | Widget, medium | Ungrouped: 1 roomy row, 2-3 compact rows, "+N in app" at 4+ | Group by Company off | W/TokenomicsWidgetEntryView.swift:405-448 |
| S213 | Widget, medium | No data | No snapshot | W/TokenomicsWidgetEntryView.swift:397-399 |
| S214 | Widget, large | Grouped, up to 6 rows + share link | Group by Company on | W/TokenomicsWidgetEntryView.swift:605-653 |
| S215 | Widget, large | Grouped, "+N in app" | 7+ pools | W/TokenomicsWidgetEntryView.swift:608-643 |
| S216 | Widget, large | Ungrouped: 1-3 roomy, 4-7 compact, "+N in app" at 8+ | Group by Company off | W/TokenomicsWidgetEntryView.swift:542-600 |
| S217 | Widget, large | No data | No snapshot | W/TokenomicsWidgetEntryView.swift:534-536 |
| S218 | Widget, extra-large portrait | Large layout; "+N" only past 13 grouped or 14 ungrouped rows | macOS 27 and its SDK | W/TokenomicsWidgetEntryView.swift:140-144; W/TokenomicsWidgets.swift:55-63 |
| S219 | Widget rows | Company header with indented pool rows and a surface badge | Two pools of one company | W/TokenomicsWidgetEntryView.swift:776-839 |
| S220 | Widget rows | One bar / two bars | Provider windows | W/TokenomicsWidgetEntryView.swift:863-884 |
| S221 | Widget, all sizes | Refresh arrow turning | Tap refresh | W/TokenomicsWidgetEntryView.swift:360-370, 975-1008 |
| S222 | Widget, all sizes | Dark / light theme | System appearance | W/TokenomicsWidgetEntryView.swift:39-65 |
| S223 | Widget gallery | Sample data (Claude, Codex, Gemini, Copilot) | Placeholder / gallery preview | W/TokenomicsWidgets.swift:21-32, 95-132 |
| S224 | Siri / Shortcuts / Spotlight | Reply text: usage, no usage yet, not connected, refreshing, refreshed moments ago | Check Usage / Refresh Usage actions | Tokenomics/App/UsageIntents.swift:13-19, 46-63 |

## Not reachable

- **"Coming soon" popover view:** V/PopoverView.swift:501-502, 879-895. `supportsUsageTracking` returns true for every provider (M/Provider.swift:112-126).
- **"Coming Soon" badges:** V/AIConnectionsView.swift:579-582 and O/ProviderChooserView.swift:186, 259-262. `hasAPI` is always true (M/Provider.swift:176-181).
- **Launcher card subtitle "N of M providers connected.":** V/PopoverView.swift:1311. The card only shows when nothing is connected (line 75).
- **WelcomeRingView:** V/Components/WelcomeRingView.swift. Its only uses are its own previews (98, 104).
- **WindowChromePreview and V/WidgetPreview.swift:** all call sites are `#Preview` blocks. WidgetPreview.swift is also wrapped in `#if DEBUG`.
- **Welcome "skip":** O/WelcomeView.swift:14 takes `onSkip`, but no button calls it.
- **Three connector errors:** `.oauthCancelled` ("Sign-in was cancelled."), `.keychainWriteFailed`, `.caskInstallFailed` (M/ProviderConnector.swift:219, 235, 243). A grep finds no code that raises them.
- **`.skipped` step:** dismissed before it paints (VM/ConnectorViewModel.swift:388-393).
- **Copilot token sheet:** C/CopilotConnector.swift:203-206 needs `onRequestAuth`; the only constructor call omits it (O/ConnectorContainer.swift:521).
- **ElevenLabs API-key connector screen:** C/APIKeyConnector.swift:219-224. The factory sends ElevenLabs to the extension connector (O/ConnectorContainer.swift:547-555).
- **"Heads up" box on the sign-in preview:** the one connector that emits this step passes no heads-up text (C/ClaudeConnector.swift:627-634). Only previews set it.
- **AppError texts for signed out, token expired, keychain and API key, plus the "Refresh" label:** M/AppError.swift:35, 43, 45, 47; V/PopoverView.swift:921. These errors become connection states first (VM/UsageViewModel.swift:1571-1605).
- **Checking spinner on a single checklist row:** S/DetectStep.swift:27, 189, 198. The item builder only makes installed / not installed (V/ConnectorView.swift:630-718).
- **Accented widget theme:** W/TokenomicsWidgetEntryView.swift:69. `current` never returns it (32-34).
- **First menu bar error branch:** VM/UsageViewModel.swift:336-338. It needs a signed-in, unhidden provider that isn't visible, which the visibility rule excludes.
- **S41 and S42 with Group by Company ON:** pool lists only hold visible providers (VM/UsageViewModel.swift:299-304).

## Source mismatches that affect test screens

- The setup plan offers "Paste your ElevenLabs API key" (Svc/PlanBuilder.swift:228, 247), but that step opens the browser-extension flow (O/ConnectorContainer.swift:547-555).
- The setup plan says "Install Cursor via Homebrew" (Svc/PlanBuilder.swift:187), but the flow opens cursor.com (C/CursorConnector.swift:33, 168).

## Copy strings with Mac-only wording

Preview-only strings are left out. "…" marks text I shortened. I also included macOS, Safari, Trash and the Command key, which were not in your list.

**App and models**
- Tokenomics/App/UsageIntents.swift:25: "Open the Tokenomics menu bar popover."
- M/AppError.swift:45 (not reachable): "Session expired — re-authenticate in your terminal, then click Refresh."
- M/AppError.swift:47 (not reachable): "Keychain access needed — click Allow Access to let Tokenomics read Claude Code's sign-in."
- M/Provider.swift:191: "OpenAI's coding agent, in Terminal"
- M/Provider.swift:192: "Google's coding agent, in Terminal"
- M/Provider.swift:513: "Keychain access needed"
- M/AIConnectionsLayout.swift:138: "<name> needs keychain access"
- M/ProviderConnector.swift:234: "Tokenomics couldn't open that app on your Mac."
- M/ProviderConnector.swift:236 (not reachable): "We couldn't securely store your sign-in. Check Keychain Access permissions."
- M/ProviderConnector.swift:240: "Homebrew install was cancelled. You'll need to approve the admin prompt to continue."
- M/ProviderConnector.swift:242: "Homebrew couldn't download. Check your internet connection and try again."
- M/ProviderConnector.swift:244 (not reachable): "The install didn't complete. Check that Homebrew is working and try again."
- M/ProviderConnector.swift:246: "Tokenomics needs your permission to open Terminal."
- M/ProviderConnector.swift:250: "Tokenomics couldn't find <name> on this Mac."
- M/ProviderConnector.swift:269: "Open System Settings"

**Popover and settings**
- V/PopoverView.swift:710: "macOS may ask twice. Enter your Mac password\nand choose "Always Allow" each time."
- V/PopoverView.swift:717, 736: "macOS didn't allow access. Try again."
- V/PopoverView.swift:1032: "Launch at Login"
- V/PopoverView.swift:1070: "Tokenomics for Safari"
- V/PopoverView.swift:1071: "Track your web AI usage in Safari."
- V/PopoverView.swift:1194: "Quit Tokenomics"
- V/AIConnectionsView.swift:70: "Drag to reorder. Turn a service on to add it to the menu bar."
- V/AIConnectionsView.swift:78, 406: "On this Mac"
- V/AIConnectionsView.swift:83: "In your menu bar"
- V/AIConnectionsView.swift:279, 294: "Show in menu bar"
- V/AIConnectionsView.swift:648: "macOS didn't allow access. Try again."
- V/NotificationsView.swift:134: "Notifications are disabled in System Settings."
- V/DisplayModeMenuView.swift:12: "Menu Bar Display"
- V/AboutView.swift:75: "A menu bar app that shows your AI usage limits at a glance, across coding, chat, image, voice and music tools."
- V/AboutView.swift:91: "Tokenomics for Safari →"
- V/HowItWorksView.swift:57: "Tokenomics reads credentials stored by each AI tool on your Mac, …"
- V/HowItWorksView.swift:62: "Menu Bar Icon"
- V/HowItWorksView.swift:134: "Hold ⌘ (Command) and drag a provider tab sideways to change its position in the popover. …"
- V/HowItWorksView.swift:144: "… macOS may ask to "access data from other apps" — … No data leaves your Mac …"
- V/HowItWorksView.swift:157: "How does the menu bar decide which provider to show?"
- V/DebugMenuView.swift:78: "… Widgets + menu-bar rings also reflect demo data. …"
- V/UninstallView.swift:89: "Tokenomics removes only what it added. Everything else on your Mac stays as it is."
- V/UninstallView.swift:146: "Your settings and saved keys are gone. To finish, drag\nthe Tokenomics app (or its disk image) to the Trash."

**Onboarding**
- O/WelcomeView.swift:35: "At a glance, from the menu bar.\nTokenomics works with Claude, Codex, Gemini, Copilot, Cursor, and more."
- O/WelcomeView.swift:111: "Tokenomics reads usage data locally.\nYour tokens never leave your Mac."
- S/PermissionsStep.swift:119: "Keychain access"
- S/PermissionsStep.swift:120: "Lets Tokenomics read your Claude Code sign-in. macOS may ask twice. Enter your Mac password and choose "Always Allow" each time."
- S/PermissionsStep.swift:121: "Keychain access denied"
- S/PermissionsStep.swift:122: "Tokenomics couldn't read your Claude Code sign-in. Click Try again and choose "Always Allow" when macOS asks."
- S/PermissionsStep.swift:123: "Open Keychain Access"
- S/PermissionsStep.swift:136: "… your information never leaves your Mac."
- S/PermissionsStep.swift:137: "… The first time, macOS may ask twice. Enter your Mac password and choose "Always Allow" each time."
- S/MultiSelectStep.swift:103: "We pre-checked anything we noticed on your Mac. Uncheck anything you don't use, or check what we missed."
- S/AutoConnectStep.swift:283: "We read these straight from your Mac — no sign-in needed."
- S/AutoConnectStep.swift:323: "Already connected on your Mac" (fallback for services other than the five named ones)
- S/DetectStep.swift:82, 212: "Checking your Mac…"
- S/APIKeyPasteStep.swift:41: "Saved to macOS Keychain. Tokenomics reads it only when checking your usage — never sends it anywhere else."
- S/AwaitExternalAuthView.swift:79: "You're signed in when Terminal says “Login successful.”"
- S/AwaitExternalAuthView.swift:111: "Waiting for Terminal…"
- S/AwaitExternalAuthView.swift:172: "Terminal"
- S/AwaitExternalAuthView.swift:192: "Waiting for Terminal to open…"
- O/ProviderChooserView.swift:297: "… A few steps, like installing Homebrew or signing in to Claude Code, open Terminal for you. …"
- V/ConnectorView.swift:167: "You only do this once — the key lives in macOS Keychain after this; Tokenomics never sees it again after you paste it."
- V/ConnectorView.swift:229, 623: "Checking your Mac…"
- V/ConnectorView.swift:237: "Installing <name> in Terminal…"
- V/ConnectorView.swift:272: "Follow the steps in Terminal — press Return and enter your Mac password when asked. We'll continue automatically once <name> is ready."
- V/ConnectorView.swift:365: "Waiting for Terminal…"
- V/ConnectorView.swift:486: "In System Settings, go to Privacy & Security → Automation, find Tokenomics, and turn on Terminal. Then click Try again."
- V/ConnectorView.swift:594: "Tokenomics reads usage from the Cursor app on your Mac."
- V/ConnectorView.swift:664, 666: "Homebrew"
- V/ConnectorView.swift:667: "Package manager for macOS"

**Setup plan and connectors**
- Svc/PlanBuilder.swift:140, 144, 148, 164: "Already installed on your Mac — we just need to read your credentials."
- Svc/PlanBuilder.swift:156: "Already installed on your Mac — we just need to read your local data."
- Svc/PlanBuilder.swift:183: "Install the gh CLI via Homebrew and sign in."
- Svc/PlanBuilder.swift:187: "Install Cursor via Homebrew and sign in."
- C/BrowserExtensionConnector.swift:159: "… It talks to the AI sites you use and to Tokenomics on your Mac, and nowhere else."
- C/BrowserExtensionConnector.swift:206: "Safari support is on the way"
- C/BrowserExtensionConnector.swift:208: "Tokenomics for Safari isn't on the App Store yet. …"
- C/ClaudeConnector.swift:141: "Opening Terminal…"
- C/ClaudeConnector.swift:142: "If macOS asks whether Tokenomics can control Terminal, **choose Allow**. Terminal opens right after."
- C/ClaudeConnector.swift:162: "We're waiting for your successful login. **You'll know you're done when Terminal says Login successful** — close Terminal then and come back here."
- C/ClaudeConnector.swift:163: "Open Terminal again"
- C/ClaudeConnector.swift:362: "Tokenomics couldn't open Terminal."
- C/ClaudeConnector.swift:378: "Allow keychain access"
- C/ClaudeConnector.swift:379: "Tokenomics needs permission to read your Claude Code sign-in. macOS may ask twice. Enter your Mac password and choose "Always Allow" each time."
- C/ClaudeConnector.swift:380: "macOS didn't allow access. Try again."
- C/ClaudeConnector.swift:593: "Tokenomics also adds a line to ~/<file> so Terminal can find Claude Code."
- C/ClaudeConnector.swift:609: "Your version of Claude Code signs in as part of its setup in Terminal. Here's what's going to happen:"
- C/ClaudeConnector.swift:611: "**Pick a text style** in Terminal, then **Claude account with subscription** if you're on Pro / Max"
- C/ClaudeConnector.swift:613, 623: "**Paste the code** into Terminal, only if your browser shows one"
- C/ClaudeConnector.swift:614, 624: "**Come back here** when Terminal says **Login successful**"
- C/ClaudeConnector.swift:619: "Next, sign in with your Anthropic account. Claude Code starts it from Terminal — here's what's going to happen:"
- C/ClaudeConnector.swift:633: "Open Terminal"
- C/CursorConnector.swift:233: "Cursor is a separate Mac app. Once it's installed and you've signed in to it once, …"
- C/CodexConnector.swift:596, C/GeminiConnector.swift:703, C/CopilotConnector.swift:536: "Install Homebrew"
- C/CodexConnector.swift:597, C/GeminiConnector.swift:704, C/CopilotConnector.swift:537: "Tokenomics needs Homebrew to install <Codex / Gemini / the GitHub CLI>. Homebrew is the standard Mac package manager — about 2 minutes to install."
- C/CodexConnector.swift:598, C/GeminiConnector.swift:705, C/CopilotConnector.swift:538: Homebrew install command shown on the card
- C/CodexConnector.swift:599, C/GeminiConnector.swift:706, C/CopilotConnector.swift:539: "We'll open Terminal and install Homebrew with your permission. You'll be asked for your password once. This is Homebrew's official installer, straight from brew.sh."
- C/CodexConnector.swift:600, C/GeminiConnector.swift:707, C/CopilotConnector.swift:540: "Already have Homebrew? Skip this step"
- C/CodexConnector.swift:605, C/GeminiConnector.swift:712: "Now we'll install Node.js using Homebrew. About 30 seconds, no extra permissions needed."
- C/CodexConnector.swift:606, C/GeminiConnector.swift:713, C/CopilotConnector.swift:546: "brew install node" / "brew install gh"
- C/CodexConnector.swift:607, C/GeminiConnector.swift:714: "This is the official Node.js package, straight from Homebrew."
- C/CopilotConnector.swift:547: "… Tokenomics runs `gh auth login` after this — same flow you'd use in Terminal."
- Svc/GuidedInstallRunner.swift:609 (printed in the Terminal window): "Homebrew is installed. You can close this window and go back to Tokenomics."
- Svc/GuidedInstallRunner.swift:644: "Homebrew's installer stopped before finishing. Check the Terminal window for details, then try again."
- Svc/GuidedInstallRunner.swift:649: "Homebrew didn't finish installing. If Terminal is still working, let it finish, then try again."
- Svc/GuidedInstallRunner.swift:762: "Couldn't open Terminal."

No user-visible string contains "Finder" or "Dock". The widget target has no Mac-only strings.
