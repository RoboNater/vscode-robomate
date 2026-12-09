import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { ActiveHubsTreeProvider, HubItem } from './activeHubsTree';
import { TaskQueueTreeProvider } from './taskQueueTree';
import { WorktreeDiffProvider, RobomateGitContentProvider } from './worktreeDiffTree';
import { MissionControlViewProvider } from './missionControlView';
import { SowLauncherPanel } from './sowLauncherPanel';
import { EnterpriseForgeService } from './forgeService';
import { CostTrackerService } from './costTracker';
import { HubEndpoint, OperatorQuestion, RobomateHubClient, discoverLocalHubs } from './hubClient';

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
  const pollTimer = setInterval(() => {
    syncActiveHubs();
  }, 10000);
  context.subscriptions.push({ dispose: () => clearInterval(pollTimer) });

  // 6. Commands
  context.subscriptions.push(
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

    vscode.commands.registerCommand('robomate.openSowLauncher', async (item?: any) => {
      const taskData = item || {
        key: 'RTR-4739',
        summary: 'Cockpit Flood Light Mode Selection (BLUE/OFF/WHITE)'
      };
      await SowLauncherPanel.createOrShow(context.extensionUri, taskData, activeStreamingClient);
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
    })
  );
}

export function deactivate(): void {
  activeStreamingClient?.dispose();
}
