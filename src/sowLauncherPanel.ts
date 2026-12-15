import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs/promises';
import { JiraIssueSummary } from './forgeService';
import { EnvironmentCheckResult, runPreFlightChecks } from './envChecker';
import { RobomateHubClient } from './hubClient';

function escapeHtml(str: string): string {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m] || m));
}

export type TaskLauncherData = Partial<JiraIssueSummary> & {
  filePath?: string;
  url?: string;
  repository?: string;
  baseBranch?: string;
  account?: string;
  forge?: 'github' | 'gitlab' | 'jira';
};

export class SowLauncherPanel {
  public static currentPanel: SowLauncherPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private readonly extensionUri: vscode.Uri;
  private disposables: vscode.Disposable[] = [];
  private taskData: TaskLauncherData;
  private envChecks: EnvironmentCheckResult[] = [];

  public static async createOrShow(
    extensionUri: vscode.Uri,
    taskData: TaskLauncherData,
    hubClient?: RobomateHubClient
  ): Promise<SowLauncherPanel> {
    const column = vscode.window.activeTextEditor
      ? vscode.window.activeTextEditor.viewColumn
      : undefined;

    if (SowLauncherPanel.currentPanel) {
      SowLauncherPanel.currentPanel.panel.reveal(column);
      SowLauncherPanel.currentPanel.updateTaskData(taskData);
      return SowLauncherPanel.currentPanel;
    }

    const title = `Prepare Run: ${taskData.key || 'SOW'}`;
    const panel = vscode.window.createWebviewPanel(
      'robomate.sowLauncher',
      title,
      column || vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [extensionUri]
      }
    );

    SowLauncherPanel.currentPanel = new SowLauncherPanel(panel, extensionUri, taskData, hubClient);
    return SowLauncherPanel.currentPanel;
  }

  private constructor(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    taskData: TaskLauncherData,
    private hubClient?: RobomateHubClient
  ) {
    this.panel = panel;
    this.extensionUri = extensionUri;
    this.taskData = taskData;

    this.updateWebview();

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    this.panel.webview.onDidReceiveMessage(
      async (message) => {
        switch (message.type) {
          case 'openInBrowser': {
            if (message.url) {
              await vscode.env.openExternal(vscode.Uri.parse(message.url));
            }
            break;
          }
          case 'rescanEnv': {
            await this.scanEnvironment();
            break;
          }
          case 'saveToml': {
            await this.saveTomlConfig(message.config);
            break;
          }
          case 'launchTeam': {
            try {
              await this.launchRun(message.config);
              this.panel.webview.postMessage({ type: 'launchStatus', status: 'success' });
            } catch (err: any) {
              vscode.window.showErrorMessage(`Failed to launch run: ${err.message}`);
              this.panel.webview.postMessage({ type: 'launchStatus', status: 'error', message: err.message });
            }
            break;
          }
        }
      },
      null,
      this.disposables
    );

    this.scanEnvironment();
  }

  public updateTaskData(taskData: TaskLauncherData): void {
    this.taskData = taskData;
    this.updateWebview();
    this.scanEnvironment();
  }

  private async scanEnvironment(): Promise<void> {
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    this.envChecks = await runPreFlightChecks(ws);
    this.panel.webview.postMessage({
      type: 'envUpdate',
      checks: this.envChecks
    });
  }

  private async saveTomlConfig(config: any): Promise<void> {
    const issueKey = config.key || this.taskData.key || 'run';
    const safeKey = issueKey.replace(/^[#]/, 'issue-');
    let statementPath = config.statementPath || this.taskData.filePath;
    if (!statementPath) {
      const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || 'C:\\workspace';
      statementPath = path.join(ws, `${safeKey}-statement.md`).replace(/\\/g, '/');
    } else {
      statementPath = statementPath.replace(/\\/g, '/');
    }
    config.statementPath = statementPath;

    this.taskData.repository = config.repository;
    this.taskData.baseBranch = config.baseBranch;
    this.taskData.account = config.account;
    this.taskData.summary = config.summary;
    this.taskData.description = config.acceptanceCriteria;
    this.taskData.filePath = statementPath;

    const body = [
      `# Statement of Work: ${issueKey} — ${config.summary || ''}`,
      ``,
      `**Issue Key:** [${issueKey}](${this.taskData.url || '#'})  `,
      `**Repository:** \`${config.repository}\`  `,
      `**Base Branch:** \`${config.baseBranch}\`  `,
      `**Target Delivery Branch:** \`${config.baseBranch}\`  `,
      `**Account:** \`${config.account}\`  `,
      `**Parent Story:** ${config.parentKey || 'N/A'}  `,
      ``,
      `---`,
      ``,
      `## 1. Objective`,
      ``,
      config.summary || '',
      ``,
      `---`,
      ``,
      `## 2. Acceptance Criteria`,
      ``,
      config.acceptanceCriteria || '- Pass all unit tests\n- Comply with coding standards',
      ``
    ].join('\n');
    await fs.writeFile(statementPath, body, 'utf8');

    const defaultName = `${safeKey}-config.toml`;
    const uri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(
        path.join(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || 'C:\\workspace', defaultName)
      ),
      filters: { 'TOML Files': ['toml'] }
    });

    if (uri) {
      const tomlContent = this.generateToml(config);
      await fs.writeFile(uri.fsPath, tomlContent, 'utf8');
      vscode.window.showInformationMessage(`Saved run configuration to ${path.basename(uri.fsPath)}`);
    }
  }

  private generateToml(config: any): string {
    const pathsConfig = vscode.workspace.getConfiguration('robomate.paths');
    const agentsConfig = vscode.workspace.getConfiguration('robomate.agents');
    const execConfig = vscode.workspace.getConfiguration('robomate.execution');
    const policyConfig = vscode.workspace.getConfiguration('robomate.policy');
    const postRunConfig = vscode.workspace.getConfiguration('robomate.postRun');

    const runParentDir = pathsConfig.get<string>('runParentDir') || 'C:/workspace/runs';
    const laneTmpRoot = pathsConfig.get<string>('laneTmpRoot') || '';

    const aliceHarness = config.aliceHarness || agentsConfig.get<string>('orchestrator.harness') || 'claude-code';
    const aliceModel = agentsConfig.get<string>('orchestrator.model') || '';
    const aliceEffort = agentsConfig.get<string>('orchestrator.effort') || '';

    const bobHarness = config.bobHarness || agentsConfig.get<string>('implementer.harness') || 'codex';
    const bobModel = agentsConfig.get<string>('implementer.model') || '';
    const bobEffort = agentsConfig.get<string>('implementer.effort') || '';

    const charlieHarness = config.charlieHarness || agentsConfig.get<string>('reviewer.harness') || 'claude-code';
    const charlieModel = agentsConfig.get<string>('reviewer.model') || '';
    const charlieEffort = agentsConfig.get<string>('reviewer.effort') || '';

    const deniseFrom = agentsConfig.get<string>('doctor.settingsFrom') || 'bob';
    const deniseHarness = agentsConfig.get<string>('doctor.harness') || '';
    const deniseModel = agentsConfig.get<string>('doctor.model') || '';
    const deniseEffort = agentsConfig.get<string>('doctor.effort') || '';
    const deniseCleanLogin = agentsConfig.get<boolean>('doctor.cleanLogin') || false;

    const autoStart = execConfig.get<boolean>('autoStart') ?? true;
    const pytestWorkers = execConfig.get<number>('pytestWorkers') ?? 4;
    const workspaceSetup = config.runtime === 'devcontainer' ? 'container' : (execConfig.get<string>('workspaceSetup') || 'none');
    const maxResumes = execConfig.get<number>('maxResumes') ?? 32;
    const joinWindowSeconds = execConfig.get<number>('joinWindowSeconds') ?? 120;

    const mergeMethod = config.mergeMethod || policyConfig.get<string>('mergeMethod') || 'merge';
    const allowNoCi = config.allowNoCi ?? policyConfig.get<boolean>('allowNoCi') ?? true;
    const maxReviewRounds = config.maxReviewRounds || policyConfig.get<number>('maxReviewRounds') || 3;
    const maxWallMinutes = policyConfig.get<number>('maxWallMinutes') || 180;
    const deliver = policyConfig.get<string>('deliver') || 'merge';
    const onDone = policyConfig.get<string>('onDone') || 'release';
    const reservations = policyConfig.get<string>('reservations') || '409';

    const isWindows = process.platform === 'win32';
    let postRunHarness = postRunConfig.get<string>('harness') || 'codex';
    if (isWindows && postRunHarness === 'claude') {
      postRunHarness = 'codex';
    }
    const postRunModel = postRunConfig.get<string>('model') || '';
    const postRunEffort = postRunConfig.get<string>('effort') || '';

    const isJira = /^[A-Z][A-Z0-9]+-\d+$/i.test(config.key || this.taskData.key || '');
    const isBlackhawk = isJira || (config.key || this.taskData.key || '').startsWith('RTR-');
    const defaultRepo = isBlackhawk
      ? 'https://gitlab.us.lmco.com/rotary-systems-portfolio/blackhawk/blackhawk_ownship.git'
      : 'https://github.com/ghcaveman/robomate';
    const defaultAccount = isBlackhawk ? (process.env.USERNAME || 'e134978') : 'ghcaveman';

    const targetRepo = config.repository || this.taskData.repository || defaultRepo;
    const targetForge = config.forge || this.taskData.forge || (targetRepo.includes('gitlab') ? 'gitlab' : 'github');
    const safeKey = (config.key || 'run').replace(/^[#]/, 'issue-');
    const account = config.account || this.taskData.account || defaultAccount;

    const lines: string[] = [
      `# robomate run configuration generated by VS Code Robomate Extension`,
      `repository = "${targetRepo}"`,
      `run_parent_dir = "${runParentDir.replace(/\\/g, '/')}"`,
      `run_dir = "${safeKey.toLowerCase()}"`,
      `hub_name = "${safeKey.toLowerCase().replace(/[^a-z0-9]/g, '')}"`,
      config.statementPath ? `work_file = "${config.statementPath.replace(/\\/g, '/')}"` : `# work_file = "statement.md"`,
      `forge = "${targetForge}"`,
      `account = "${account}"`,
      reservations ? `reservations = "${reservations}"` : ``,
      laneTmpRoot ? `lane_tmp_root = "${laneTmpRoot.replace(/\\/g, '/')}"` : ``,
      ``,
      `alice_harness = "${aliceHarness}"`,
      aliceModel ? `alice_model = "${aliceModel}"` : `# alice_model = ""`,
      aliceEffort ? `alice_effort = "${aliceEffort}"` : `# alice_effort = ""`,
      ``,
      `bob_harness = "${bobHarness}"`,
      bobModel ? `bob_model = "${bobModel}"` : `# bob_model = ""`,
      bobEffort ? `bob_effort = "${bobEffort}"` : `# bob_effort = ""`,
      ``,
      `charlie_harness = "${charlieHarness}"`,
      charlieModel ? `charlie_model = "${charlieModel}"` : `# charlie_model = ""`,
      charlieEffort ? `charlie_effort = "${charlieEffort}"` : `# charlie_effort = ""`,
      ``,
      `denise_settings_from = "${deniseFrom}"`,
      deniseHarness ? `denise_harness = "${deniseHarness}"` : `# denise_harness = ""`,
      deniseModel ? `denise_model = "${deniseModel}"` : `# denise_model = ""`,
      deniseEffort ? `denise_effort = "${deniseEffort}"` : `# denise_effort = ""`,
      `denise_clean_login = ${deniseCleanLogin ? 'true' : 'false'}`,
      ``,
      `auto_start = ${autoStart ? 'true' : 'false'}`,
      `pytest_workers = ${pytestWorkers}`,
      `workspace_setup = "${workspaceSetup}"`,
      `max_resumes = ${maxResumes}`,
      `join_window_s = ${joinWindowSeconds}.0`,
      ``,
      `post_run_mode = "${postRunConfig.get<string>('mode') || 'auto'}"`,
      `post_run_agent = "${postRunConfig.get<string>('agent') || 'fresh'}"`,
      postRunHarness ? `post_run_harness = "${postRunHarness}"` : `# post_run_harness = ""`,
      postRunModel ? `post_run_model = "${postRunModel}"` : `# post_run_model = ""`,
      postRunEffort ? `post_run_effort = "${postRunEffort}"` : `# post_run_effort = ""`,
      isWindows ? `post_run_allow_unsandboxed = true` : ``,
      ``,
      `[policy]`,
      `deliver = "${deliver}"`,
      `merge_method = "${mergeMethod}"`,
      `allow_no_ci = ${allowNoCi ? 'true' : 'false'}`,
      `max_review_rounds = ${maxReviewRounds}`,
      `max_wall_minutes = ${maxWallMinutes}`,
      `on_done = "${onDone}"`
    ];

    return lines.filter(l => l !== '').join('\n') + '\n';
  }

  private async launchRun(config: any): Promise<void> {
    const issueKey = config.key || this.taskData.key || 'run';
    const safeKey = issueKey.replace(/^[#]/, 'issue-');

    // 1. Sync statement file with the user's modifications in the webview
    let statementPath = config.statementPath || this.taskData.filePath;
    if (!statementPath) {
      const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || 'C:\\workspace';
      statementPath = path.join(ws, `${safeKey}-statement.md`).replace(/\\/g, '/');
    } else {
      statementPath = statementPath.replace(/\\/g, '/');
    }

    const body = [
      `# Statement of Work: ${issueKey} — ${config.summary || ''}`,
      ``,
      `**Issue Key:** [${issueKey}](${this.taskData.url || '#'})  `,
      `**Repository:** \`${config.repository || this.taskData.repository || 'https://github.com/ghcaveman/robomate'}\`  `,
      `**Base Branch:** \`${config.baseBranch || this.taskData.baseBranch || 'I990_WindowsUpgradeFix'}\`  `,
      `**Target Delivery Branch:** \`${config.baseBranch || this.taskData.baseBranch || 'I990_WindowsUpgradeFix'}\`  `,
      `**Account:** \`${config.account || this.taskData.account || 'ghcaveman'}\`  `,
      `**Parent Story:** ${config.parentKey || 'N/A'}  `,
      ``,
      `---`,
      ``,
      `## 1. Objective`,
      ``,
      config.summary || '',
      ``,
      `---`,
      ``,
      `## 2. Acceptance Criteria`,
      ``,
      config.acceptanceCriteria || '- Pass all unit tests\n- Comply with coding standards',
      ``
    ].join('\n');
    await fs.writeFile(statementPath, body, 'utf8');

    // 2. Write TOML run config
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || 'C:\\workspace';
    const tomlPath = path.join(ws, `${safeKey.toLowerCase()}-run.toml`);
    config.statementPath = statementPath;
    const tomlContent = this.generateToml(config);
    await fs.writeFile(tomlPath, tomlContent, 'utf8');

    // 3. Launch run via integrated terminal or hub.submit if available
    if (this.hubClient) {
      try {
        const stmtContent = await fs.readFile(statementPath, 'utf8');
        await this.hubClient.submitWork({
          statement: stmtContent,
          policy: {
            merge_method: config.mergeMethod || 'merge',
            allow_no_ci: config.allowNoCi !== false,
            max_review_rounds: 3
          }
        });
        vscode.window.showInformationMessage(`Submitted ${issueKey} to active Robomate Hub!`);
        return;
      } catch {
        // Fall back to terminal start script
      }
    }

    const term = vscode.window.createTerminal(`Robomate: ${issueKey}`);
    term.show();

    // Check if corporate robomate-start-run exists
    const pathsConfig = vscode.workspace.getConfiguration('robomate.paths');
    const checkout = (pathsConfig.get<string>('checkoutPath') || 'C:\\workspace\\robomate').replace(/\\/g, '/');
    const corpStartScript = 'C:/workspace/robomate-corp/bin/robomate-start-run.cmd';
    const tomlPathNormalized = tomlPath.replace(/\\/g, '/');
    try {
      await fs.access('C:\\workspace\\robomate-corp\\bin\\robomate-start-run.cmd');
      term.sendText(`"${corpStartScript}" --config "${tomlPathNormalized}"`);
    } catch {
      term.sendText(`uv run --locked --project "${checkout}" python "${checkout}/scripts/start-run.py" --config "${tomlPathNormalized}"`);
    }

    vscode.window.showInformationMessage(`Started Robomate run for ${issueKey} in Terminal.`);
  }

  private updateWebview(): void {
    this.panel.webview.html = this.getHtml();
  }

  private getHtml(): string {
    const iconUri = this.panel.webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'icon.png'));
    const key = this.taskData.key || 'Draft';
    const summary = this.taskData.summary || '';
    const parentKey = this.taskData.parentKey || 'N/A';
    const jiraConfig = vscode.workspace.getConfiguration('robomate.integrations');
    const jiraBase = (jiraConfig.get<string>('jiraUrl') || 'https://lmco-jiradc.us.lmco.com:8443').replace(/\/$/, '');
    const taskUrl = this.taskData.url || (/^[A-Z][A-Z0-9]+-\d+$/i.test(key) ? `${jiraBase}/browse/${encodeURIComponent(key)}` : '');
    const desc = this.taskData.description || '- Pass all unit tests\n- Comply with coding standards';
    const isJira = /^[A-Z][A-Z0-9]+-\d+$/i.test(key);
    const isBlackhawk = isJira || key.startsWith('RTR-');
    const defaultRepo = isBlackhawk
      ? 'https://gitlab.us.lmco.com/rotary-systems-portfolio/blackhawk/blackhawk_ownship.git'
      : 'https://github.com/ghcaveman/robomate';
    const defaultBranch = isBlackhawk ? 'main-embedded' : 'I990_WindowsUpgradeFix';
    const defaultAccount = isBlackhawk ? (process.env.USERNAME || 'e134978') : 'ghcaveman';

    const repository = this.taskData.repository || defaultRepo;
    const baseBranch = this.taskData.baseBranch || defaultBranch;
    const account = this.taskData.account || defaultAccount;
    const normalizedFilePath = (this.taskData.filePath || '').replace(/\\/g, '/');
    this.taskData.filePath = normalizedFilePath;

    return /* html */ `
      <!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${this.panel.webview.cspSource} https:; style-src ${this.panel.webview.cspSource} 'unsafe-inline'; script-src ${this.panel.webview.cspSource} 'unsafe-inline';" />
        <style>
          body {
            font-family: var(--vscode-font-family);
            color: var(--vscode-foreground);
            background: var(--vscode-editor-background);
            padding: 20px 24px;
            margin: 0;
            display: flex;
            flex-direction: column;
            gap: 16px;
            box-sizing: border-box;
          }
          .title-row {
            display: flex;
            justify-content: space-between;
            align-items: center;
            border-bottom: 1px solid var(--vscode-panel-border, #333);
            padding-bottom: 12px;
          }
          h2 { margin: 0; font-size: 18px; display: flex; align-items: center; gap: 8px; }
          .grid {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 20px;
          }
          .panel-box {
            background: var(--vscode-sideBar-background, #181818);
            border: 1px solid var(--vscode-panel-border, #333);
            border-radius: 6px;
            padding: 14px 16px;
            display: flex;
            flex-direction: column;
            gap: 10px;
          }
          .box-title {
            font-size: 12px;
            font-weight: 700;
            text-transform: uppercase;
            letter-spacing: 0.5px;
            color: var(--vscode-descriptionForeground, #888);
          }
          label {
            font-size: 12px;
            font-weight: 600;
            display: flex;
            flex-direction: column;
            gap: 4px;
          }
          input[type="text"], select, textarea {
            background: var(--vscode-input-background, #252526);
            color: var(--vscode-input-foreground, #ccc);
            border: 1px solid var(--vscode-input-border, #3c3c3c);
            padding: 6px 10px;
            border-radius: 4px;
            font-family: var(--vscode-font-family);
            font-size: 12px;
          }
          textarea {
            font-family: var(--vscode-editor-font-family, monospace);
            min-height: 140px;
            resize: vertical;
          }
          input:focus, select:focus, textarea:focus {
            outline: 1px solid var(--vscode-focusBorder, #007fd4);
          }

          .env-section {
            background: var(--vscode-sideBar-background, #181818);
            border: 1px solid var(--vscode-panel-border, #333);
            border-radius: 6px;
            padding: 14px 16px;
            display: flex;
            flex-direction: column;
            gap: 10px;
          }
          .env-row {
            display: flex;
            align-items: flex-start;
            gap: 10px;
            padding: 6px 8px;
            border-radius: 4px;
            font-size: 12px;
            background: rgba(0, 0, 0, 0.2);
          }
          .env-status-icon {
            font-size: 14px;
            line-height: 1;
          }
          .env-status-icon.passed { color: #52c41a; }
          .env-status-icon.warning { color: #faad14; }
          .env-status-icon.failed { color: #f5222d; }
          .env-details strong { display: block; }
          .env-hint { color: var(--vscode-descriptionForeground); font-size: 11px; margin-top: 2px; }

          .runtime-selector {
            display: flex;
            gap: 16px;
            margin-top: 4px;
          }
          .radio-card {
            display: flex;
            align-items: center;
            gap: 8px;
            cursor: pointer;
            padding: 8px 12px;
            border-radius: 4px;
            border: 1px solid var(--vscode-input-border, #3c3c3c);
            background: rgba(0, 0, 0, 0.15);
            font-size: 12px;
          }

          .footer-actions {
            display: flex;
            justify-content: flex-end;
            gap: 12px;
            margin-top: 8px;
          }
          button {
            background: var(--vscode-button-secondaryBackground, #3a3d41);
            color: var(--vscode-button-secondaryForeground, #ffffff);
            border: 1px solid var(--vscode-button-border, transparent);
            padding: 8px 16px;
            border-radius: 4px;
            cursor: pointer;
            font-size: 13px;
            font-weight: 600;
          }
          button:hover { background: var(--vscode-button-secondaryHoverBackground, #45494e); }
          button.primary {
            background: var(--vscode-button-background, #0e639c);
            color: var(--vscode-button-foreground, #ffffff);
          }
          button.primary:hover { background: var(--vscode-button-hoverBackground, #1177bb); }
          button.warn-btn {
            background: #d46b08;
            color: #fff;
          }
          button.warn-btn:hover { background: #fa8c16; }
        </style>
      </head>
      <body>
        <div class="title-row">
          <h2><img src="${iconUri}" alt="Robomate" style="width:24px; height:24px; object-fit:contain;" /> Pre-Flight Run Launcher: <span id="issueKeyHeader">${key}</span></h2>
          <div style="display:flex; gap:8px;">
            ${taskUrl ? `<button id="openBrowserBtn" title="Open task in external browser">🌐 Open in Browser ↗</button>` : ''}
            <button id="rescanBtn">↻ Re-scan Environment</button>
            <button id="saveTomlBtn">Save TOML Config</button>
          </div>
        </div>

        <div class="grid">
          <!-- Left Column: SOW -->
          <div class="panel-box">
            <div class="box-title">Statement of Work (SOW)</div>
            <label>
              Issue Summary
              <input type="text" id="summaryInput" value="${escapeHtml(summary)}" />
            </label>
            <label>
              Parent Story / Epic
              <input type="text" id="parentInput" value="${escapeHtml(parentKey)}" />
            </label>
            <label>
              Acceptance Criteria (Markdown)
              <textarea id="criteriaInput">${escapeHtml(desc)}</textarea>
            </label>
          </div>

          <!-- Right Column: Target & Agent Roster -->
          <div class="panel-box">
            <div class="box-title">Target &amp; Agent Configuration</div>
            <label>
              Repository
              <input type="text" id="repoInput" value="${escapeHtml(repository)}" />
            </label>
            <label>
              Base Branch
              <input type="text" id="baseBranchInput" value="${escapeHtml(baseBranch)}" />
            </label>
            <label>
              Account / Forge User
              <input type="text" id="accountInput" value="${escapeHtml(account)}" />
            </label>

            <div style="margin-top:4px;">
              <span style="font-size:12px; font-weight:600;">Agent Roster</span>
              <div style="font-size:11px; margin-top:4px; display:flex; flex-direction:column; gap:4px; color:var(--vscode-descriptionForeground);">
                <div>• <strong>Alice (Orchestrator):</strong> Codex / gpt-5.6-terra</div>
                <div>• <strong>Bob (Implementer):</strong> Codex / gpt-5.6-terra</div>
                <div>• <strong>Charlie (Reviewer):</strong> Claude Code / sonnet-3.7</div>
              </div>
            </div>

            <label style="margin-top:8px;">
              Execution Runtime
              <div class="runtime-selector">
                <label class="radio-card">
                  <input type="radio" name="runtime" value="devcontainer" checked id="rtContainer" />
                  <span>Docker DevContainer (Isolated &amp; Recommended)</span>
                </label>
                <label class="radio-card">
                  <input type="radio" name="runtime" value="host" id="rtHost" />
                  <span>Host Native (Windows)</span>
                </label>
              </div>
            </label>
          </div>
        </div>

        <!-- Pre-Flight Environment Checklist -->
        <div class="env-section">
          <div class="box-title">Pre-Flight Environment Readiness Checklist</div>
          <div id="envCheckList" style="display:flex; flex-direction:column; gap:6px;">
            <div class="env-row"><span class="env-status-icon warning">⌛</span><span>Scanning build environment and tools...</span></div>
          </div>
        </div>

        <div class="footer-actions">
          <button class="primary" id="launchBtn">🚀 Launch Robomate Team</button>
        </div>

        <script>
          const vscode = acquireVsCodeApi();
          let currentChecks = [];

          const openBrowserBtn = document.getElementById('openBrowserBtn');
          if (openBrowserBtn) {
            openBrowserBtn.addEventListener('click', () => {
              vscode.postMessage({ type: 'openInBrowser', url: '${taskUrl}' });
            });
          }

          document.getElementById('rescanBtn').addEventListener('click', () => {
            vscode.postMessage({ type: 'rescanEnv' });
          });

          document.getElementById('saveTomlBtn').addEventListener('click', () => {
            vscode.postMessage({ type: 'saveToml', config: collectConfig() });
          });

          const launchBtn = document.getElementById('launchBtn');
          launchBtn.addEventListener('click', () => {
            launchBtn.disabled = true;
            launchBtn.textContent = '⏳ Launching Robomate Team...';
            vscode.postMessage({ type: 'launchTeam', config: collectConfig() });
          });

          document.querySelectorAll('input[name="runtime"]').forEach(radio => {
            radio.addEventListener('change', updateLaunchButtonAffordance);
          });

          window.addEventListener('message', (event) => {
            const msg = event.data;
            if (msg.type === 'envUpdate') {
              currentChecks = msg.checks || [];
              renderEnvChecks(currentChecks);
              updateLaunchButtonAffordance();
            } else if (msg.type === 'launchStatus') {
              if (msg.status === 'success') {
                launchBtn.textContent = '✔ Team Launched! Check Terminal & Mission Control';
                launchBtn.style.background = '#388a34';
                setTimeout(() => {
                  launchBtn.disabled = false;
                  launchBtn.style.background = '';
                  updateLaunchButtonAffordance();
                }, 5000);
              } else {
                launchBtn.disabled = false;
                launchBtn.textContent = '✖ Launch Failed (Check Terminal / Notification)';
                launchBtn.style.background = '#a80000';
                setTimeout(() => {
                  launchBtn.style.background = '';
                  updateLaunchButtonAffordance();
                }, 5000);
              }
            }
          });

          function collectConfig() {
            const runtime = document.querySelector('input[name="runtime"]:checked')?.value || 'devcontainer';
            return {
              key: '${escapeHtml(key)}',
              summary: document.getElementById('summaryInput').value,
              parentKey: document.getElementById('parentInput').value,
              acceptanceCriteria: document.getElementById('criteriaInput').value,
              repository: document.getElementById('repoInput').value,
              baseBranch: document.getElementById('baseBranchInput').value,
              account: document.getElementById('accountInput')?.value || '${escapeHtml(account)}',
              runtime,
              statementPath: ${JSON.stringify(normalizedFilePath)},
              forge: '${escapeHtml(this.taskData.forge || (repository.includes('gitlab') ? 'gitlab' : 'github'))}',
              aliceHarness: 'codex',
              bobHarness: 'codex',
              charlieHarness: 'claude-code',
              mergeMethod: 'merge',
              allowNoCi: true
            };
          }

          function renderEnvChecks(checks) {
            const container = document.getElementById('envCheckList');
            if (checks.length === 0) {
              container.innerHTML = '<div class="env-row">No checks available</div>';
              return;
            }

            container.innerHTML = checks.map(c => {
              const icon = c.status === 'passed' ? '✔' : (c.status === 'warning' ? '⚠' : '✖');
              return '<div class="env-row">' +
                '<span class="env-status-icon ' + c.status + '">' + icon + '</span>' +
                '<div class="env-details">' +
                  '<strong>' + escapeHtml(c.title) + ': ' + escapeHtml(c.message) + '</strong>' +
                  (c.fixSuggestion ? '<div class="env-hint">Recommendation: ' + escapeHtml(c.fixSuggestion) + '</div>' : '') +
                '</div>' +
              '</div>';
            }).join('');
          }

          function updateLaunchButtonAffordance() {
            const btn = document.getElementById('launchBtn');
            const runtime = document.querySelector('input[name="runtime"]:checked')?.value;
            const hasToolchainWarning = currentChecks.some(c => c.id === 'toolchain_native' && c.status !== 'passed');

            if (runtime === 'host' && hasToolchainWarning) {
              btn.className = 'warn-btn';
              btn.textContent = '⚠ Launch Anyway (Risk of Toolchain Escalation)';
            } else {
              btn.className = 'primary';
              btn.textContent = '🚀 Launch Robomate Team';
            }
          }

          function escapeHtml(str) {
            if (!str) return '';
            return String(str).replace(/[&<>"']/g, m => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m]));
          }
        </script>
      </body>
      </html>
    `;
  }

  public dispose(): void {
    SowLauncherPanel.currentPanel = undefined;
    this.panel.dispose();
    while (this.disposables.length) {
      const d = this.disposables.pop();
      if (d) {
        d.dispose();
      }
    }
  }
}
