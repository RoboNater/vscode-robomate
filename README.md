# Robomate Mission Control (VS Code Extension)

**Robomate Mission Control** is a native Visual Studio Code extension designed for human operators supervising teams of autonomous AI coding agents (Alice the Orchestrator, Bob the Implementer, Charlie the Reviewer, and Denise the Recovery Specialist).

---

## 1. Architectural Overview & Design Philosophy

Rather than forcing developers into a separate terminal window or an unintegrated web app, Robomate Mission Control embeds autonomous agent supervision directly into the IDE workflow. It builds on the principles of **Human-in-the-Loop (HITL) Ergonomics**:

- **Native UI First**: Global settings leverage VS Code's native `contributes.configuration` (with search, validation, theme inheritance, and settings sync) accessible directly from the **Gear icon (`⚙`)**.
- **Secure Credential Vault**: Jira and GitLab Personal Access Tokens (PATs) are stored in VS Code's OS-backed `SecretStorage` keychain, never in plain-text TOML files.
- **Dockable Bottom Panel**: The Mission Control dashboard lives in the bottom panel (alongside Terminal and Problems), preserving the primary editor for code.
- **Native Side-by-Side Diffs**: Code changed by Bob and Charlie is viewed through VS Code's native `vscode.diff` viewer rather than small embedded text boxes.
- **Security Isolation (Anti-Prompt Injection)**: Robomate's security boundary isolates agent-written progress notes from trusted system events in the timeline with a prominent `[UNTRUSTED AGENT TEXT]` warning badge.
- **Pre-Flight Toolchain Readiness**: Eliminates blind execution failures (such as the `GTestDriver` / `TD_ROOT_LIB_DIR` missing toolchain issue seen in RTR-4739) by scanning the host vs DevContainer environment before launching.

---

## 2. Key Features & UI Surfaces

### 2.1 Primary Sidebar
- **Active Runs & Worktrees (`robomate.activeHubs`)**:
  - Automatically discovers running Robomate hubs via `%LOCALAPPDATA%\robomate\hubs.json` or HTTP probe on port 8420.
  - Displays workflow state (`ACTIVE`, `ESCALATED`, `IDLE`), agent flight status (Alice, Bob, Charlie), and open operator questions.
  - Context menu actions: *Answer Question*, *Abandon Run*, *Show Run Report*.
- **Work Queue (`robomate.taskQueue`)**:
  - Directly queries Jira Data Center for assigned issues (`project = RTR AND assignee = currentUser()`).
  - Scans workspace for local `*-statement.md` drafts.
  - Clicking an issue opens the **Pre-Flight SOW & Environment Readiness Check**.
- **Agent Diffs (`robomate.changedFiles`)**:
  - Appears automatically when a run is active (`robomate.hasActiveRun`).
  - Lists every modified file in Bob's or Charlie's worktree.
  - Clicking any file opens VS Code's native side-by-side diff.

### 2.2 Bottom Panel: Mission Control (`robomate.missionControl`)
- **Agent Flight Deck**: Compact status pills showing each agent's liveness (`alive`, `stalled`, `failed`) and current hold tool (e.g., `wait_for_event`).
- **Interactive Escalation Card**:
  - Automatically expands when Alice files an operator question.
  - Presents clear radio options, optional guidance note input, and one-click submission via `hub.operator_answer`.
- **Timeline Event Stream**:
  - Long-polls `hub.timeline` with cursor tracking for zero missed events.
  - Auto-scroll toggle and visual warning badges around untrusted agent text.

### 2.3 Pre-Flight Run Launcher (`robomate.sowLauncher`)
- Displays editable SOW summary and Acceptance Criteria.
- **Environment Readiness Checklist**:
  - ✔ Clean Git Worktree Base (detects untracked changes).
  - ✔ Docker DevContainer Image verification.
  - ⚠ Host Native C++ Toolchain check (validates `GTestDriver`, `TD_ROOT_LIB_DIR`, and `clang-format`).
- **Dynamic Execution Runtime Switch**:
  - Toggle between `Docker DevContainer` (recommended) and `Host Native`.
  - When a toolchain is missing on the host, the launch button dynamically warns: `⚠ Launch Anyway (Risk of Toolchain Escalation)`.
- One-click TOML generation and team launch via `robomate-start-run`.

### 2.4 Status Bar & Ambient Alerts
- Bottom status bar shows real-time hub state: `$(robot) rtr4739: Running` or `$(warning) rtr4739: Escalated (1)`.
- When an operator question is filed, a native IDE toast warning appears with an **"Answer Now"** action.

---

## 3. Configuration & Settings (Gear Icon)

Global settings can be accessed by clicking the **Gear icon (`⚙`)** in the Robomate sidebar header or via command `Robomate: Open Settings`:

| Setting | Type | Default | Description |
|---|---|---|---|
| `robomate.hub.portRangeStart` | number | `8420` | Base port for local hub discovery |
| `robomate.agents.orchestrator.harness` | string | `"codex"` | Harness for Alice (`codex`, `claude-code`, `devin`, etc.) |
| `robomate.agents.implementer.harness` | string | `"codex"` | Harness for Bob |
| `robomate.agents.reviewer.harness` | string | `"codex"` | Harness for Charlie |
| `robomate.policy.enforceHeterogeneousReview` | boolean | `true` | Enforce different model family for reviewer |
| `robomate.policy.mergeMethod` | string | `"merge"` | Git merge strategy (`merge`, `squash`, `rebase`) |
| `robomate.policy.allowNoCi` | boolean | `true` | Allow offline execution when forge CI is absent |
| `robomate.integrations.jiraUrl` | string | `"https://lmco-jiradc.us.lmco.com:8443"` | Corporate Jira DC URL |
| `robomate.integrations.gitlabUrl` | string | `"https://gitlab.us.lmco.com"` | Corporate GitLab instance |
| `robomate.execution.runtime` | string | `"devcontainer"` | Default execution environment |

Run `Robomate: Configure Jira & Forge PATs` to securely register Personal Access Tokens in VS Code's OS Keychain.

---

## 4. Building & Packaging

```bash
# Install dependencies
npm install

# Compile TypeScript
npm run compile

# Bundle extension with esbuild
npm run build

# Package into VSIX (requires @vscode/vsce)
npx @vscode/vsce package
```

---

## 5. Directory Structure

```
C:\workspace\vscode-robomate/
├── package.json               # Extension contribution manifest
├── tsconfig.json              # TypeScript configuration
├── build.mjs                  # esbuild bundling script
├── media/
│   └── robomate-icon.svg      # Activity Bar & brand icon
└── src/
    ├── extension.ts           # Extension entrypoint, status bar, commands
    ├── hubClient.ts           # JSON-RPC 2.0 client & timeline streaming
    ├── activeHubsTree.ts      # Active Hubs & Agent TreeDataProvider
    ├── taskQueueTree.ts       # Jira DC & SOW Drafts TreeDataProvider
    ├── worktreeDiffTree.ts    # Native git diff TreeDataProvider (Bob/Charlie)
    ├── missionControlView.ts  # Bottom Panel Webview & Escalation Card
    ├── sowLauncherPanel.ts    # Pre-Flight SOW & Environment Panel
    ├── envChecker.ts          # Toolchain, DevContainer & worktree validator
    └── forgeService.ts        # Jira/GitLab API & SecretStorage vault
```
