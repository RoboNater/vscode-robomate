import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as cp from 'child_process';
import { ActiveHubsTreeProvider, HubItem, RunInfoItem, AgentItem } from './activeHubsTree';
import { TaskQueueTreeProvider, JiraTaskItem, ForgeTaskItem, EmptyQueueItem, ActionQueueItem } from './taskQueueTree';
import { WorktreeDiffProvider, RobomateGitContentProvider } from './worktreeDiffTree';
import { MissionControlViewProvider } from './missionControlView';
import { SowLauncherPanel } from './sowLauncherPanel';
import { EnterpriseForgeService } from './forgeService';
import { CostTrackerService } from './costTracker';
import { HubEndpoint, OperatorQuestion, RobomateHubClient, discoverLocalHubs } from './hubClient';

export {
  EnterpriseForgeService,
  TaskQueueTreeProvider,
  JiraTaskItem,
  ForgeTaskItem,
  EmptyQueueItem,
  ActionQueueItem
};

async function parseStatementMarkdown(filePath: string): Promise<any> {
  try {
    const raw = await fs.promises.readFile(filePath, 'utf8');
    const filename = path.basename(filePath);
    let key = filename.replace(/-statement\.md$/i, '');
    let summary = '';
    let parentKey = 'N/A';
    let repository = 'https://github.com/ghcaveman/robomate';
    let baseBranch = 'I990_WindowsUpgradeFix';
    let account = 'ghcaveman';
    let url = '';
    let description = '';

    const headerMatch = raw.match(/^#\s+Statement of Work:\s*(?:([^—\n\r]+?)\s*—\s*)?([^\n\r]+)/m);
    if (headerMatch) {
      if (headerMatch[1]) key = headerMatch[1].trim();
      if (headerMatch[2]) summary = headerMatch[2].trim();
    }

    const keyMatch = raw.match(/\*\*Issue Key:\*\*\s*(?:\[([^\]]+)\]\(([^)]+)\)|([^\n\r]+))/i);
    if (keyMatch) {
      if (keyMatch[1]) {
        key = keyMatch[1].trim();
        url = keyMatch[2]?.trim() || '';
      } else if (keyMatch[3]) {
        key = keyMatch[3].trim();
      }
    }

    const repoMatch = raw.match(/\*\*Repository:\*\*\s*`?([^`\n\r]+)`?/i);
    if (repoMatch) {
      repository = repoMatch[1].trim();
    }

    const branchMatch = raw.match(/\*\*Base Branch:\*\*\s*`?([^`\n\r]+)`?/i);
    if (branchMatch) {
      baseBranch = branchMatch[1].trim();
    }

    const accountMatch = raw.match(/\*\*(?:Account|Forge User):\*\*\s*`?([^`\n\r]+)`?/i);
    if (accountMatch) {
      account = accountMatch[1].trim();
    }

    const parentMatch = raw.match(/\*\*Parent Story:\*\*\s*(?:\[([^\]]+)\]\([^)]+\)|([^\n\r]+))/i);
    if (parentMatch) {
      parentKey = (parentMatch[1] || parentMatch[2] || 'N/A').trim();
    }

    const objMatch = raw.match(/##\s+(?:\d+\.\s*)?Objective\s*\n+([\s\S]*?)(?=\n##\s+|$)/i);
    if (objMatch && !summary) {
      summary = objMatch[1].trim().split('\n')[0].replace(/^[-*#\s]+/, '');
    }

    const criteriaMatch = raw.match(/##\s+(?:\d+\.\s*)?Acceptance Criteria\s*\n+([\s\S]*?)(?=\n##\s+|$)/i);
    const scopeMatch = raw.match(/##\s+(?:\d+\.\s*)?Scope & Requirements\s*\n+([\s\S]*?)(?=\n##\s+|$)/i);

    if (criteriaMatch && criteriaMatch[1].trim()) {
      description = criteriaMatch[1].trim();
    } else if (scopeMatch && scopeMatch[1].trim()) {
      description = scopeMatch[1].trim();
    }

    return {
      key,
      summary: summary || filename,
      parentKey,
      repository,
      baseBranch,
      account,
      description,
      url,
      filePath
    };
  } catch {
    return null;
  }
}

let activeStreamingClient: RobomateHubClient | undefined;
let statusBarItem: vscode.StatusBarItem;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  // 1. Enterprise Forge & PAT Service + Cost Tracker
  const forgeService = new EnterpriseForgeService(context.secrets);
  const costTracker = new CostTrackerService();

  // 2. Providers
  const activeHubsProvider = new ActiveHubsTreeProvider();
  const taskQueueProvider = new TaskQueueTreeProvider(forgeService);
  const diffProvider = new WorktreeDiffProvider();
  const missionControlProvider = new MissionControlViewProvider(context.extensionUri);
  const gitContentProvider = new RobomateGitContentProvider();

  // 3. Register Views & Content Providers
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(RobomateGitContentProvider.scheme, gitContentProvider),
    vscode.window.registerTreeDataProvider('robomate.activeHubs', activeHubsProvider),
    vscode.window.registerTreeDataProvider('robomate.taskQueue', taskQueueProvider),
    vscode.window.registerTreeDataProvider('robomate.changedFiles', diffProvider),
    vscode.window.registerWebviewViewProvider(MissionControlViewProvider.viewType, missionControlProvider)
  );

  // 4. Status Bar Item
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBarItem.name = 'Robomate Hub Status';
  statusBarItem.command = 'robomate.refreshHubs';
  statusBarItem.text = '$(robot) Robomate: Scanning...';
  statusBarItem.tooltip = 'Click to refresh Robomate hubs and mission control';
  statusBarItem.show();
  context.subscriptions.push(statusBarItem);

  // 5. Hub synchronization & status monitoring
  async function syncActiveHubs(): Promise<void> {
    const hubs = await activeHubsProvider.getHubs();
    if (hubs.length === 0) {
      statusBarItem.text = '$(robot) Robomate: Idle';
      statusBarItem.backgroundColor = undefined;
      statusBarItem.tooltip = 'No active Robomate hubs running on this host';
      vscode.commands.executeCommand('setContext', 'robomate.hasActiveRun', false);
      return;
    }

    // Pick first active hub for mission control
    const primary = hubs[0];
    missionControlProvider.setHubClient(primary.client, primary.endpoint);

    const status = primary.status;
    const questions = primary.questions || [];
    const runId = status?.workflow?.run_id || status?.run_id;
    const wfStatus = (status?.workflow?.status || 'idle').toUpperCase();

    // Fetch token & credit summary for live status bar
    const costSummary = await costTracker.fetchSummary(primary.client, runId);
    const creditsStr = costSummary.totals?.total_credits
      ? ` • ${costSummary.totals.total_credits.toFixed(1)} cr`
      : '';

    if (wfStatus === 'ESCALATED' || questions.length > 0) {
      statusBarItem.text = `$(warning) ${primary.endpoint.name || 'Hub'}: Escalated (${questions.length})${creditsStr}`;
      statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
      statusBarItem.tooltip = `Escalation on ${primary.endpoint.name}: Question waiting for operator input. Click to inspect.`;
    } else if (wfStatus === 'ACTIVE') {
      statusBarItem.text = `$(robot) ${primary.endpoint.name || 'Hub'}: Running${creditsStr}`;
      statusBarItem.backgroundColor = undefined;
      statusBarItem.tooltip = `Workflow active on ${primary.endpoint.name} (${runId || ''}) - ${costTracker.formatStatusBarText(costSummary)}`;
    } else {
      statusBarItem.text = `$(robot) ${primary.endpoint.name || 'Hub'}: ${wfStatus}${creditsStr}`;
      statusBarItem.backgroundColor = undefined;
      statusBarItem.tooltip = `Hub ${primary.endpoint.name} at ${primary.endpoint.url}`;
    }

    if (status && runId) {
      vscode.commands.executeCommand('setContext', 'robomate.hasActiveRun', true);

      // Locate Bob's worktree for diff inspection
      const checkoutDir = status.checkout || primary.endpoint.checkout || primary.endpoint.repo_root;
      if (checkoutDir) {
        // Robomate worktrees are typically at <parent>/<hub>/bob or <checkout>.robomate/<hub>/bob
        const possibleWorktrees = [
          path.join(path.dirname(checkoutDir), `${primary.endpoint.name}.robomate`, primary.endpoint.name, 'bob'),
          path.join(checkoutDir, '.robomate', primary.endpoint.name, 'bob'),
          path.join(path.dirname(checkoutDir), `${primary.endpoint.name}.robomate`, 'bob'),
          checkoutDir
        ];
        const targetWorktree = possibleWorktrees.find((p) => fs.existsSync(p)) || possibleWorktrees[0];
        diffProvider.setTargetWorktree(targetWorktree, 'HEAD', 'bob');
      }
    } else {
      vscode.commands.executeCommand('setContext', 'robomate.hasActiveRun', false);
    }

    // Start streaming if not already streaming from this client
    if (!activeStreamingClient || activeStreamingClient.endpoint.url !== primary.endpoint.url) {
      activeStreamingClient?.dispose();
      activeStreamingClient = primary.client;
      primary.client.startTimelineStream(
        (records) => {
          missionControlProvider.pushTimelineRecords(records);
          diffProvider.refresh();
        },
        (question) => {
          syncActiveHubs();
          vscode.window
            .showWarningMessage(
              `Alice filed an operator question on ${primary.endpoint.name}: "${question.question.substring(0, 80)}..."`,
              'Answer Now'
            )
            .then((selection) => {
              if (selection === 'Answer Now') {
                vscode.commands.executeCommand('robomate.answerEscalation', primary.endpoint, question);
              }
            });
        }
      );
    }
  }

  // Initial sync and periodic poll
  await syncActiveHubs();
  activeHubsProvider.refresh();
  const pollTimer = setInterval(() => {
    syncActiveHubs();
    activeHubsProvider.refresh();
  }, 5000);
  context.subscriptions.push({ dispose: () => clearInterval(pollTimer) });

  // 6. Commands
  context.subscriptions.push(
    vscode.commands.registerCommand('robomate.startHub', async (item?: any) => {
      const pathsConfig = vscode.workspace.getConfiguration('robomate.paths');
      const checkout = pathsConfig.get<string>('checkoutPath') || 'C:\\workspace\\robomate';
      const corpScript = 'C:\\workspace\\robomate-corp\\bin\\robomate.cmd';

      let targetDir: string | undefined;
      let hubName: string | undefined;
      if (item instanceof HubItem) {
        hubName = item.endpoint.name;
        targetDir = item.endpoint.checkout || item.endpoint.repo_root;
      }
      if (!targetDir) {
        targetDir = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || 'C:\\workspace';
      }

      let useCorp = false;
      try {
        await fs.promises.access(corpScript);
        useCorp = true;
      } catch {
        useCorp = false;
      }

      const term = vscode.window.createTerminal({
        name: hubName ? `Robomate Hub: ${hubName}` : 'Robomate Hub',
        cwd: targetDir
      });
      term.show();

      if (useCorp) {
        term.sendText(`"${corpScript}" up`);
      } else {
        term.sendText(`uv run --locked --project "${checkout}" robomate up`);
      }

      vscode.window.showInformationMessage(`Starting Robomate Hub${hubName ? ` '${hubName}'` : ''} in Terminal...`);
      setTimeout(() => {
        syncActiveHubs();
        activeHubsProvider.refresh();
      }, 3000);
    }),

    vscode.commands.registerCommand('robomate.stopHub', async (item?: any) => {
      const pathsConfig = vscode.workspace.getConfiguration('robomate.paths');
      const checkout = pathsConfig.get<string>('checkoutPath') || 'C:\\workspace\\robomate';
      const corpScript = 'C:\\workspace\\robomate-corp\\bin\\robomate.cmd';

      const hubName = item instanceof HubItem ? item.endpoint.name : undefined;
      const targetDir = (item instanceof HubItem && (item.endpoint.checkout || item.endpoint.repo_root))
        ? (item.endpoint.checkout || item.endpoint.repo_root)
        : (vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || 'C:\\workspace');

      const term = vscode.window.createTerminal({
        name: 'Robomate CLI',
        cwd: targetDir
      });
      term.show();

      let useCorp = false;
      try {
        await fs.promises.access(corpScript);
        useCorp = true;
      } catch {
        useCorp = false;
      }

      if (useCorp) {
        term.sendText(`"${corpScript}" down${hubName ? ` --hub "${hubName}"` : ''}`);
      } else {
        term.sendText(`uv run --locked --project "${checkout}" robomate down${hubName ? ` --hub "${hubName}"` : ''}`);
      }

      vscode.window.showInformationMessage(`Stopping Robomate Hub${hubName ? ` '${hubName}'` : ''}...`);
      setTimeout(() => {
        syncActiveHubs();
        activeHubsProvider.refresh();
      }, 2500);
    }),

    vscode.commands.registerCommand('robomate.forgetHub', async (item?: any) => {
      const hubName = item instanceof HubItem ? item.endpoint.name : undefined;
      const confirm = await vscode.window.showWarningMessage(
        hubName ? `Forget stopped hub '${hubName}' from machine registry?` : 'Forget all stopped hubs from machine registry?',
        { modal: true },
        'Forget'
      );
      if (confirm !== 'Forget') {
        return;
      }

      const pathsConfig = vscode.workspace.getConfiguration('robomate.paths');
      const checkout = pathsConfig.get<string>('checkoutPath') || 'C:\\workspace\\robomate';
      const corpScript = 'C:\\workspace\\robomate-corp\\bin\\robomate.cmd';

      let useCorp = false;
      try {
        await fs.promises.access(corpScript);
        useCorp = true;
      } catch {
        useCorp = false;
      }

      const cmd = useCorp
        ? `"${corpScript}" forget ${hubName ? `"${hubName}"` : '--all'}`
        : `uv run --locked --project "${checkout}" robomate forget ${hubName ? `"${hubName}"` : '--all'}`;

      cp.exec(cmd, (err) => {
        if (!err) {
          vscode.window.showInformationMessage(`Removed stopped hub${hubName ? ` '${hubName}'` : 's'} from registry.`);
        } else {
          vscode.window.showWarningMessage(`Notice: ${err.message}`);
        }
        syncActiveHubs();
      });
    }),

    vscode.commands.registerCommand('robomate.updateTool', async () => {
      const corpInstallScript = 'C:\\workspace\\robomate-corp\\install.sh';
      let hasCorp = false;
      try {
        await fs.promises.access(corpInstallScript);
        hasCorp = true;
      } catch {
        hasCorp = false;
      }

      const pathsConfig = vscode.workspace.getConfiguration('robomate.paths');
      const checkout = pathsConfig.get<string>('checkoutPath') || 'C:\\workspace\\robomate';

      const term = vscode.window.createTerminal('Robomate Update');
      term.show();

      if (hasCorp) {
        vscode.window.showInformationMessage('Updating Robomate via corporate install.sh...');
        term.sendText(`bash "${corpInstallScript}"`);
      } else {
        vscode.window.showInformationMessage('Updating Robomate via git pull and uv sync...');
        term.sendText(`git -C "${checkout}" pull && uv sync --locked --all-packages --compile-bytecode --project "${checkout}" && python "${path.join(checkout, 'scripts', 'install-tool.py')}" --repository "${checkout}" --ref main`);
      }
    }),

    vscode.commands.registerCommand('robomate.refreshHubs', async () => {
      activeHubsProvider.refresh();
      taskQueueProvider.refresh();
      diffProvider.refresh();
      await syncActiveHubs();
      vscode.window.setStatusBarMessage('Robomate hubs refreshed', 2000);
    }),

    vscode.commands.registerCommand('robomate.openSettings', () => {
      vscode.commands.executeCommand('workbench.action.openSettings', '@ext:robomate.vscode-robomate');
    }),

    vscode.commands.registerCommand('robomate.configureTokens', async () => {
      await forgeService.promptAndStoreTokens();
      taskQueueProvider.refresh();
    }),

    vscode.commands.registerCommand('robomate.createSowDraft', async (item?: any) => {
      let key = '';
      let summary = '';
      let description = '';
      let url = '';
      let repository = 'RoboNater/robomate';

      if (item instanceof JiraTaskItem) {
        key = item.issue.key;
        summary = item.issue.summary;
        description = item.issue.description;
        url = item.issue.url || forgeService.getJiraIssueUrl(item.issue.key);
      } else if (item instanceof ForgeTaskItem) {
        key = item.issue.key;
        summary = item.issue.title;
        description = item.issue.description;
        url = item.issue.url;
      } else {
        const input = await vscode.window.showInputBox({
          title: 'Robomate: Create Statement of Work (SOW) Draft',
          prompt: 'Enter GitHub issue URL, number (e.g. 990 or #990), Jira key (e.g. RTR-4739), or draft name',
          placeHolder: 'e.g. https://github.com/RoboNater/robomate/issues/990 or 990',
          ignoreFocusOut: true
        });

        if (!input || !input.trim()) {
          return;
        }

        const trimmed = input.trim();
        const ghUrlMatch = trimmed.match(/github\.com\/([^/]+)\/([^/]+)\/issues\/(\d+)/i);
        const ghNumMatch = trimmed.match(/^#?(\d+)$/);
        const jiraMatch = trimmed.match(/^[A-Z][A-Z0-9]+-\d+$/i);

        if (ghUrlMatch) {
          const owner = ghUrlMatch[1];
          const repo = ghUrlMatch[2];
          const issueNum = ghUrlMatch[3];
          key = `#${issueNum}`;
          url = trimmed;
          repository = `${owner}/${repo}`;
          try {
            const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/issues/${issueNum}`, {
              headers: { 'User-Agent': 'vscode-robomate' },
              signal: AbortSignal.timeout(4000)
            });
            if (res.ok) {
              const data = (await res.json()) as { title?: string; body?: string };
              summary = data.title || `Issue ${key}`;
              description = data.body || '';
            }
          } catch {
            summary = `Issue ${key}`;
          }
        } else if (ghNumMatch) {
          const issueNum = ghNumMatch[1];
          key = `#${issueNum}`;
          url = `https://github.com/RoboNater/robomate/issues/${issueNum}`;
          repository = 'RoboNater/robomate';
          try {
            const res = await fetch(`https://api.github.com/repos/RoboNater/robomate/issues/${issueNum}`, {
              headers: { 'User-Agent': 'vscode-robomate' },
              signal: AbortSignal.timeout(4000)
            });
            if (res.ok) {
              const data = (await res.json()) as { title?: string; body?: string };
              summary = data.title || `Issue ${key}`;
              description = data.body || '';
            }
          } catch {
            summary = `Issue ${key}`;
          }
        } else if (jiraMatch) {
          key = trimmed.toUpperCase();
          url = forgeService.getJiraIssueUrl(key);
          summary = `${key} Task`;
        } else {
          key = trimmed.replace(/\s+/g, '-');
          summary = trimmed;
        }
      }

      if (!summary) {
        summary = `Task ${key}`;
      }

      const safeKey = key.replace(/^[#]/, 'issue-').replace(/[^a-zA-Z0-9_-]/g, '_');
      const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || 'C:\\workspace';
      const filename = `${safeKey}-statement.md`;
      const fullPath = path.join(ws, filename);

      const content = [
        `# Statement of Work: ${key} — ${summary}`,
        ``,
        `**Issue Key:** [${key}](${url || '#'})  `,
        `**Repository:** \`${repository}\`  `,
        `**Base Branch:** \`main\`  `,
        `**Target Delivery Branch:** \`main\`  `,
        ``,
        `## 1. Objective`,
        ``,
        summary,
        ``,
        `## 2. Scope & Requirements`,
        ``,
        description ? description.trim() : `- [ ] Implement required changes\n- [ ] Update tests`,
        ``,
        `## 3. Acceptance Criteria`,
        ``,
        `- Pass all unit and integration tests`,
        `- Verification on target environment`,
        ``
      ].join('\n');

      try {
        await fs.promises.writeFile(fullPath, content, 'utf8');
        taskQueueProvider.refresh();

        const doc = await vscode.workspace.openTextDocument(fullPath);
        await vscode.window.showTextDocument(doc);

        const selection = await vscode.window.showInformationMessage(
          `Created SOW draft: ${filename}`,
          'Open in SOW Launcher'
        );

        if (selection === 'Open in SOW Launcher') {
          vscode.commands.executeCommand('robomate.openSowLauncher', {
            key: safeKey,
            summary,
            description,
            filePath: fullPath,
            url
          });
        }
      } catch (err: any) {
        vscode.window.showErrorMessage(`Failed to create SOW draft: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('robomate.openSowLauncher', async (item?: any) => {
      let taskData = item;
      if (item instanceof JiraTaskItem) {
        taskData = {
          key: item.issue.key,
          summary: item.issue.summary,
          description: item.issue.description,
          status: item.issue.status,
          url: item.issue.url,
          parentKey: item.issue.parentKey,
          repository: 'https://gitlab.us.lmco.com/rotary-systems-portfolio/blackhawk/blackhawk_ownship.git',
          baseBranch: 'main-embedded',
          account: process.env.USERNAME || 'e134978',
          forge: 'gitlab'
        };
      } else if (item instanceof ForgeTaskItem) {
        const isGl = item.issue.forge === 'gitlab';
        taskData = {
          key: item.issue.key,
          summary: item.issue.title,
          description: item.issue.description,
          status: item.issue.status,
          url: item.issue.url,
          repository: isGl
            ? 'https://gitlab.us.lmco.com/rotary-systems-portfolio/blackhawk/blackhawk_ownship.git'
            : 'https://github.com/ghcaveman/robomate',
          baseBranch: isGl ? 'main-embedded' : 'I990_WindowsUpgradeFix',
          account: isGl ? (process.env.USERNAME || 'e134978') : 'ghcaveman',
          forge: item.issue.forge
        };
      } else if (item?.filePath) {
        const parsed = await parseStatementMarkdown(item.filePath);
        taskData = parsed || item;
      } else if (!taskData) {
        taskData = {
          key: 'Draft',
          summary: 'New Statement of Work',
          description: '- Pass all unit tests\n- Comply with coding standards',
          repository: 'https://github.com/ghcaveman/robomate',
          baseBranch: 'I990_WindowsUpgradeFix',
          account: 'ghcaveman',
          forge: 'github'
        };
      }
      await SowLauncherPanel.createOrShow(context.extensionUri, taskData, activeStreamingClient);
    }),

    vscode.commands.registerCommand('robomate.openInBrowser', async (target?: any) => {
      let url: string | undefined;

      if (typeof target === 'string') {
        url = target;
      } else if (target instanceof JiraTaskItem) {
        url = target.issue.url || forgeService.getJiraIssueUrl(target.issue.key);
      } else if (target instanceof ForgeTaskItem) {
        url = target.issue.url;
      } else if (target instanceof RunInfoItem) {
        url = target.status.pr?.url || forgeService.getOriginWebUrl(target.status.origin);
      } else if (target && typeof target === 'object') {
        if (target.url) {
          url = target.url;
        } else if (target.issue?.url) {
          url = target.issue.url;
        } else if (target.issue?.key) {
          url = forgeService.getJiraIssueUrl(target.issue.key);
        } else if (target.key && /^[A-Z][A-Z0-9]+-\d+$/i.test(target.key)) {
          url = forgeService.getJiraIssueUrl(target.key);
        } else if (target.status?.pr?.url) {
          url = target.status.pr.url;
        }
      }

      if (!url) {
        // Check active run PR first if any
        const hubs = await activeHubsProvider.getHubs();
        const activePrUrl = hubs.find((h) => h.status?.pr?.url)?.status?.pr?.url;

        const picks = await forgeService.getAllAvailableTaskPicks();
        if (activePrUrl) {
          picks.unshift({
            label: '$(git-pull-request) Active Run PR / MR',
            description: 'Current Worktree Pull/Merge Request',
            detail: activePrUrl,
            url: activePrUrl
          });
        }

        if (picks.length === 0) {
          vscode.window.showInformationMessage('No Jira tasks, Forge issues, or active PRs found to open.');
          return;
        }

        const chosen = await vscode.window.showQuickPick(picks, {
          title: 'Robomate: Open in Web Browser',
          placeHolder: 'Select a Jira task, Forge issue, or PR to open in your browser'
        });

        if (chosen && chosen.url) {
          url = chosen.url;
        }
      }

      if (url) {
        try {
          await vscode.env.openExternal(vscode.Uri.parse(url));
        } catch (err: any) {
          vscode.window.showErrorMessage(`Failed to open URL in browser: ${err.message}`);
        }
      }
    }),

    vscode.commands.registerCommand('robomate.answerEscalation', async (endpoint?: HubEndpoint, question?: OperatorQuestion) => {
      let client = activeStreamingClient;
      if (endpoint && (!client || client.endpoint.url !== endpoint.url)) {
        client = new RobomateHubClient(endpoint);
      }

      if (!question && client) {
        const qRes = await client.getOpenQuestions().catch(() => ({ questions: [] }));
        question = qRes.questions[0];
      }

      if (!question || !client) {
        vscode.window.showInformationMessage('No open operator questions pending on active hub.');
        return;
      }

      const options = question.options || ['Retry', 'Abandon'];
      const pick = await vscode.window.showQuickPick(
        options.map((opt, idx) => ({
          label: `Option ${idx + 1}: ${opt}`,
          optionIndex: idx + 1,
          description: idx === 0 ? 'Recommended' : ''
        })),
        {
          title: `Answer Question #${question.question_id} from ${question.actor || 'Alice'}`,
          placeHolder: question.question,
          ignoreFocusOut: true
        }
      );

      if (!pick) {
        return;
      }

      const note = await vscode.window.showInputBox({
        title: 'Optional Guidance Note for Alice',
        prompt: 'Provide any additional context or environment changes (optional):',
        ignoreFocusOut: true
      });

      try {
        await client.answerQuestion(question.question_id, pick.optionIndex, note);
        vscode.window.showInformationMessage(`Submitted Option ${pick.optionIndex} to Alice. Workflow resuming.`);
        await syncActiveHubs();
      } catch (err: any) {
        vscode.window.showErrorMessage(`Failed to submit answer: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('robomate.abandonRun', async (item?: any) => {
      const client = activeStreamingClient;
      if (!client) {
        vscode.window.showInformationMessage('No active Robomate hub client.');
        return;
      }

      const status = await client.getStatus().catch(() => null);
      const runId = status?.workflow?.run_id || status?.run_id;
      if (!runId) {
        vscode.window.showInformationMessage('No active run to abandon.');
        return;
      }

      const confirm = await vscode.window.showWarningMessage(
        `Abandon active run ${runId}? This terminates all running agent sessions.`,
        { modal: true },
        'Abandon Run'
      );

      if (confirm === 'Abandon Run') {
        const reason = await vscode.window.showInputBox({
          prompt: 'Reason for abandonment:',
          value: 'Operator requested abort'
        });
        try {
          await client.abandonRun(runId, reason);
          vscode.window.showInformationMessage(`Run ${runId} abandoned.`);
          await syncActiveHubs();
        } catch (err: any) {
          vscode.window.showErrorMessage(`Failed to abandon run: ${err.message}`);
        }
      }
    }),

    vscode.commands.registerCommand('robomate.showRunReport', async (item?: any) => {
      const client = activeStreamingClient;
      if (!client) {
        vscode.window.showInformationMessage('No active Robomate hub connected.');
        return;
      }

      try {
        const report = await client.getRunReport();
        const doc = await vscode.workspace.openTextDocument({
          content: report.markdown || '# Robomate Operator Report\n\nNo report data available.',
          language: 'markdown'
        });
        await vscode.window.showTextDocument(doc, { preview: true, viewColumn: vscode.ViewColumn.Beside });
      } catch (err: any) {
        vscode.window.showErrorMessage(`Failed to fetch report: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('robomate.exportMetrics', async (item?: any) => {
      const client = activeStreamingClient;
      if (!client) {
        vscode.window.showInformationMessage('No active Robomate hub connected to export metrics from.');
        return;
      }
      await costTracker.exportMetricsCsv(client);
    }),

    vscode.commands.registerCommand('robomate.tailAgentLog', async (item?: any) => {
      const resolved = await resolveAgentAndPaths(item);
      if (!resolved) {
        return;
      }
      const { agentName, runDir, checkoutPath } = resolved;
      const termName = `Robomate: Log (${agentName})`;
      let term = vscode.window.terminals.find((t) => t.name === termName);
      if (!term) {
        term = vscode.window.createTerminal({
          name: termName,
          cwd: runDir
        });
      }
      term.show();
      term.sendText(`uv run --project "${checkoutPath}" python "${path.join(checkoutPath, 'scripts', 'view-agent-log.py')}" --run-dir "${runDir}" ${agentName} --follow --hide-waits`);
      vscode.window.showInformationMessage(`Following ${agentName}'s log in terminal...`);
    }),

    vscode.commands.registerCommand('robomate.openAgentTerminal', async (item?: any) => {
      const resolved = await resolveAgentAndPaths(item);
      if (!resolved) {
        return;
      }
      const { agentName, runDir, checkoutPath, hubCheckout } = resolved;
      const termName = `Robomate: ${agentName} (Interactive)`;
      let term = vscode.window.terminals.find((t) => t.name === termName);
      if (!term) {
        term = vscode.window.createTerminal({
          name: termName,
          cwd: runDir
        });
      }
      term.show();
      term.sendText(`uv run --project "${checkoutPath}" python "${path.join(checkoutPath, 'scripts', 'agent-launcher.py')}" resume ${agentName} --hub "${hubCheckout}" --interactive`);
      vscode.window.showInformationMessage(`Resumed ${agentName} in interactive terminal.`);
    }),

    vscode.commands.registerCommand('robomate.askAgent', async (item?: any) => {
      const resolved = await resolveAgentAndPaths(item);
      if (!resolved) {
        return;
      }
      const { agentName, runDir, checkoutPath, hubCheckout } = resolved;
      const termName = `Robomate: Ask ${agentName}`;
      let term = vscode.window.terminals.find((t) => t.name === termName);
      if (!term) {
        term = vscode.window.createTerminal({
          name: termName,
          cwd: runDir
        });
      }
      term.show();
      term.sendText(`uv run --project "${checkoutPath}" python "${path.join(checkoutPath, 'scripts', 'agent-launcher.py')}" ask ${agentName} --hub "${hubCheckout}"`);
      vscode.window.showInformationMessage(`Opened Q&A session with ${agentName}.`);
    })
  );
}

async function resolveAgentAndPaths(item?: any): Promise<{ agentName: string; runDir: string; checkoutPath: string; hubCheckout: string } | undefined> {
  const pathsConfig = vscode.workspace.getConfiguration('robomate.paths');
  const checkoutPath = pathsConfig.get<string>('checkoutPath') || 'C:\\workspace\\robomate';

  let agentName = '';
  let endpoint = activeStreamingClient?.endpoint;
  let status: any;

  if (item instanceof AgentItem || (item && item.agent && item.agent.name)) {
    agentName = item.agent.name;
    if (item.endpoint) {
      endpoint = item.endpoint;
    }
    if (item.status) {
      status = item.status;
    }
  } else if (typeof item === 'string') {
    agentName = item;
  }

  if (!agentName) {
    const pick = await vscode.window.showQuickPick(['bob (Implementer)', 'alice (Orchestrator)', 'charlie (Reviewer)'], {
      placeHolder: 'Select an agent'
    });
    if (!pick) {
      return undefined;
    }
    agentName = pick.split(' ')[0];
  }

  const hubCheckout = endpoint?.checkout || endpoint?.repo_root || status?.checkout || status?.repo_root || 'C:\\workspace';
  
  // Resolve runDir (parent of checkout or state_dir)
  let runDir = path.dirname(hubCheckout);
  if (endpoint?.state_dir) {
    const candidate = path.dirname(path.dirname(path.dirname(endpoint.state_dir)));
    if (fs.existsSync(path.join(candidate, 'logs'))) {
      runDir = candidate;
    }
  }
  if (!fs.existsSync(path.join(runDir, 'logs'))) {
    // If not found yet, check parent runs directory
    const runParentDir = pathsConfig.get<string>('runParentDir') || 'C:\\workspace\\runs';
    const activeRunId = status?.run_id || status?.workflow?.run_id;
    if (activeRunId && fs.existsSync(runParentDir)) {
      try {
        const subdirs = fs.readdirSync(runParentDir);
        for (const sub of subdirs) {
          const candidate = path.join(runParentDir, sub);
          if (fs.existsSync(path.join(candidate, 'logs', `${agentName}.log`))) {
            runDir = candidate;
            break;
          }
        }
      } catch {
        // Fall back to runDir
      }
    }
  }

  return { agentName, runDir, checkoutPath, hubCheckout };
}

export function deactivate(): void {
  activeStreamingClient?.dispose();
}
