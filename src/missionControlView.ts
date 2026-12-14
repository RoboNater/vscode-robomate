import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { HubEndpoint, HubStatusResult, OperatorQuestion, RobomateHubClient, TimelineRecord } from './hubClient';

function getRecentAgentLogLines(endpoint: HubEndpoint | undefined, agentName: string, maxLines = 60): string[] {
  if (!endpoint) return [];
  const checkout = endpoint.checkout || endpoint.repo_root;
  if (!checkout) return [];
  let runDir = path.dirname(checkout);
  if (endpoint.state_dir) {
    const candidate = path.dirname(path.dirname(path.dirname(endpoint.state_dir)));
    if (fs.existsSync(path.join(candidate, 'logs'))) {
      runDir = candidate;
    }
  }
  const logFile = path.join(runDir, 'logs', `${agentName}.log`);
  if (!fs.existsSync(logFile)) return [];
  try {
    const stat = fs.statSync(logFile);
    const readSize = Math.min(stat.size, 128 * 1024);
    const fd = fs.openSync(logFile, 'r');
    const buffer = Buffer.alloc(readSize);
    fs.readSync(fd, buffer, 0, readSize, stat.size - readSize);
    fs.closeSync(fd);
    const rawText = buffer.toString('utf8');
    const lines = rawText.split(/\r?\n/).filter(l => l.trim().length > 0);
    return lines.slice(-maxLines);
  } catch {
    return [];
  }
}

export class MissionControlViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'robomate.missionControl';
  private view?: vscode.WebviewView;
  private currentEndpoint?: HubEndpoint;
  private timelineRecords: TimelineRecord[] = [];

  constructor(
    private readonly extensionUri: vscode.Uri,
    private hubClient?: RobomateHubClient
  ) {}

  public setHubClient(client: RobomateHubClient, endpoint?: HubEndpoint): void {
    this.hubClient = client;
    this.currentEndpoint = endpoint || client.endpoint;
    this.refreshState();
  }

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri]
    };

    webviewView.webview.html = this.getHtmlForWebview(webviewView.webview);

    webviewView.webview.onDidReceiveMessage(async (msg) => {
      if (!this.hubClient) {
        if (msg.type === 'refresh') {
          vscode.commands.executeCommand('robomate.refreshHubs');
        } else if (msg.type === 'openSettings') {
          vscode.commands.executeCommand('robomate.openSettings');
        }
        return;
      }

      switch (msg.type) {
        case 'answerQuestion': {
          try {
            await this.hubClient.answerQuestion(
              Number(msg.questionId),
              Number(msg.option),
              msg.note
            );
            vscode.window.showInformationMessage(
              `Submitted Option ${msg.option} to Alice. Workflow resuming...`
            );
            await this.refreshState();
          } catch (err: any) {
            vscode.window.showErrorMessage(`Failed to answer question: ${err.message}`);
          }
          break;
        }
        case 'refresh': {
          await this.refreshState();
          break;
        }
        case 'openSettings': {
          vscode.commands.executeCommand('robomate.openSettings');
          break;
        }
        case 'openReport': {
          vscode.commands.executeCommand('robomate.showRunReport');
          break;
        }
        case 'abandonRun': {
          const runId = msg.runId;
          const confirm = await vscode.window.showWarningMessage(
            `Are you sure you want to abandon run ${runId || ''}?`,
            { modal: true },
            'Abandon Run'
          );
          if (confirm === 'Abandon Run') {
            try {
              await this.hubClient.abandonRun(runId || '', 'Operator requested abort');
              vscode.window.showInformationMessage('Run abandoned successfully.');
              await this.refreshState();
            } catch (err: any) {
              vscode.window.showErrorMessage(`Failed to abandon run: ${err.message}`);
            }
          }
          break;
        }
        case 'openInBrowser': {
          if (msg.url) {
            await vscode.env.openExternal(vscode.Uri.parse(msg.url));
          }
          break;
        }
        case 'exportCsv': {
          vscode.commands.executeCommand('robomate.exportMetrics');
          break;
        }
        case 'tailAgentLog': {
          vscode.commands.executeCommand('robomate.tailAgentLog', msg.agentName);
          break;
        }
        case 'openAgentTerminal': {
          vscode.commands.executeCommand('robomate.openAgentTerminal', msg.agentName);
          break;
        }
        case 'askAgent': {
          vscode.commands.executeCommand('robomate.askAgent', msg.agentName);
          break;
        }
        case 'getAgentLog': {
          const lines = getRecentAgentLogLines(this.currentEndpoint, msg.agentName, 60);
          this.view?.webview.postMessage({
            type: 'agentLogData',
            agentName: msg.agentName,
            lines
          });
          break;
        }
      }
    });

    this.refreshState();
  }

  public async refreshState(): Promise<void> {
    if (!this.view || !this.hubClient) {
      return;
    }

    try {
      const [status, questionsRes, tokenSummary] = await Promise.all([
        this.hubClient.getStatus().catch(() => null),
        this.hubClient.getOpenQuestions().catch(() => ({ questions: [] as OperatorQuestion[] })),
        this.hubClient.rpc('hub.token_summary', {}).catch(() => null)
      ]);

      this.view.webview.postMessage({
        type: 'stateUpdate',
        endpoint: this.currentEndpoint,
        status,
        questions: questionsRes?.questions || [],
        tokenSummary
      });
    } catch {
      // Hub might be offline
    }
  }

  public pushTimelineRecords(records: TimelineRecord[]): void {
    this.timelineRecords.push(...records);
    if (this.timelineRecords.length > 200) {
      this.timelineRecords = this.timelineRecords.slice(-200);
    }
    this.view?.webview.postMessage({ type: 'timelineAppend', records });
  }

  private getRecentAgentLogLines(endpoint: HubEndpoint | undefined, agentName: string, maxLines = 60): string[] {
    return getRecentAgentLogLines(endpoint, agentName, maxLines);
  }

  private getHtmlForWebview(webview: vscode.Webview): string {
    const iconUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'icon.png'));
    return /* html */ `
      <!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="UTF-8" />
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https:; style-src ${webview.cspSource} 'unsafe-inline'; script-src ${webview.cspSource} 'unsafe-inline';" />
        <style>
          :root {
            --badge-bg: var(--vscode-badge-background, #4d4d4d);
            --badge-fg: var(--vscode-badge-foreground, #ffffff);
            --warn-bg: var(--vscode-inputValidation-warningBackground, #352a05);
            --warn-border: var(--vscode-inputValidation-warningBorder, #b89500);
            --err-bg: var(--vscode-inputValidation-errorBackground, #5a1d1d);
            --err-border: var(--vscode-inputValidation-errorBorder, #be1100);
            --pass-fg: var(--vscode-testing-iconPassed, #73c991);
          }
          body {
            font-family: var(--vscode-font-family);
            font-size: var(--vscode-font-size);
            color: var(--vscode-foreground);
            background: var(--vscode-panel-background);
            margin: 0;
            padding: 10px 14px;
            display: flex;
            flex-direction: column;
            gap: 10px;
            box-sizing: border-box;
          }
          .header-bar {
            display: flex;
            justify-content: space-between;
            align-items: center;
            border-bottom: 1px solid var(--vscode-panel-border, #333);
            padding-bottom: 8px;
            flex-wrap: wrap;
            gap: 8px;
          }
          .hub-meta {
            display: flex;
            align-items: center;
            gap: 8px;
            font-weight: 600;
          }
          .status-tag {
            padding: 2px 8px;
            border-radius: 4px;
            font-size: 11px;
            text-transform: uppercase;
            letter-spacing: 0.5px;
          }
          .status-tag.active { background: #135200; color: #95de64; border: 1px solid #237804; }
          .status-tag.escalated { background: #614700; color: #ffe58f; border: 1px solid #ad8b00; }
          .status-tag.completed { background: #092b00; color: #b7eb8f; }
          .status-tag.offline { background: #262626; color: #8c8c8c; }

          .btn-group {
            display: flex;
            gap: 6px;
            align-items: center;
          }
          button {
            background: var(--vscode-button-secondaryBackground, #3a3d41);
            color: var(--vscode-button-secondaryForeground, #ffffff);
            border: 1px solid var(--vscode-button-border, transparent);
            padding: 4px 10px;
            border-radius: 3px;
            cursor: pointer;
            font-size: 12px;
            display: inline-flex;
            align-items: center;
            gap: 4px;
          }
          button:hover {
            background: var(--vscode-button-secondaryHoverBackground, #45494e);
          }
          button.primary {
            background: var(--vscode-button-background, #0e639c);
            color: var(--vscode-button-foreground, #ffffff);
          }
          button.primary:hover {
            background: var(--vscode-button-hoverBackground, #1177bb);
          }
          button.danger {
            background: #a8071a;
            color: #fff;
          }
          button.danger:hover {
            background: #cf1322;
          }

          .agent-deck {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
            gap: 8px;
          }
          .agent-card {
            background: rgba(0, 0, 0, 0.2);
            border: 1px solid var(--vscode-panel-border, #333);
            border-radius: 6px;
            padding: 8px 10px;
            display: flex;
            flex-direction: column;
            gap: 6px;
          }
          .agent-card.busy {
            border-color: #237804;
            background: rgba(35, 120, 4, 0.08);
          }
          .agent-card.stalled {
            border-color: #ad8b00;
            background: rgba(173, 139, 0, 0.08);
          }
          .agent-card.failed {
            border-color: #cf1322;
            background: rgba(207, 19, 34, 0.08);
          }
          .agent-card-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
          }
          .agent-name {
            font-weight: 700;
            font-size: 12px;
            display: flex;
            align-items: center;
            gap: 6px;
          }
          .agent-role {
            font-weight: 400;
            font-size: 11px;
            color: var(--vscode-descriptionForeground);
          }
          .pill {
            padding: 2px 8px;
            border-radius: 10px;
            font-size: 10px;
            text-transform: uppercase;
            font-weight: 600;
            background: var(--badge-bg);
            color: var(--badge-fg);
            display: inline-flex;
            align-items: center;
            gap: 4px;
          }
          .pill.failed {
            background: var(--err-bg);
            border: 1px solid var(--err-border);
            color: #ffa39e;
          }
          .pill.stalled {
            background: var(--warn-bg);
            border: 1px solid var(--warn-border);
            color: #ffe58f;
          }
          .pill.busy {
            background: #135200;
            border: 1px solid #237804;
            color: #95de64;
          }
          .pill.alive {
            border: 1px solid #237804;
          }
          .agent-meta-row {
            display: flex;
            justify-content: space-between;
            align-items: center;
            font-size: 11px;
            color: var(--vscode-descriptionForeground);
          }
          .agent-note-box {
            font-size: 11px;
            font-style: italic;
            color: var(--vscode-descriptionForeground, #ccc);
            background: rgba(255, 255, 255, 0.04);
            border-left: 3px solid var(--vscode-textLink-foreground, #3794ff);
            padding: 4px 8px;
            border-radius: 0 4px 4px 0;
            max-height: 56px;
            overflow-y: auto;
            line-height: 1.35;
          }
          .agent-card-actions {
            display: flex;
            gap: 6px;
            margin-top: 2px;
          }
          .agent-card-actions button {
            padding: 2px 8px;
            font-size: 11px;
          }

          .log-tab-bar {
            display: flex;
            align-items: center;
            gap: 4px;
            border-bottom: 1px solid var(--vscode-panel-border, #333);
            margin-top: 6px;
            padding-bottom: 0;
          }
          .log-tab {
            padding: 5px 10px;
            font-size: 11px;
            font-weight: 600;
            cursor: pointer;
            color: var(--vscode-descriptionForeground);
            border: 1px solid transparent;
            border-bottom: none;
            border-radius: 4px 4px 0 0;
            user-select: none;
          }
          .log-tab:hover {
            color: var(--vscode-foreground);
          }
          .log-tab.active {
            color: var(--vscode-foreground);
            background: rgba(0, 0, 0, 0.25);
            border-color: var(--vscode-panel-border, #333);
            border-bottom: 1px solid var(--vscode-panel-background);
            margin-bottom: -1px;
          }

          .escalation-card {
            background: var(--warn-bg);
            border: 1px solid var(--warn-border);
            border-radius: 6px;
            padding: 12px 14px;
            display: none;
            flex-direction: column;
            gap: 8px;
          }
          .escalation-card.active {
            display: flex;
          }
          .escalation-header {
            font-weight: 700;
            display: flex;
            align-items: center;
            gap: 6px;
            color: #fff1b8;
          }
          .escalation-prompt {
            font-size: 13px;
            line-height: 1.4;
            margin: 0;
            color: var(--vscode-foreground);
          }
          .options-list {
            display: flex;
            flex-direction: column;
            gap: 6px;
            margin-top: 4px;
          }
          .radio-label {
            display: flex;
            align-items: center;
            gap: 8px;
            cursor: pointer;
            padding: 6px 8px;
            border-radius: 4px;
            background: rgba(0, 0, 0, 0.2);
            font-size: 12px;
          }
          .radio-label:hover {
            background: rgba(255, 255, 255, 0.08);
          }
          .guidance-box {
            display: flex;
            gap: 8px;
            margin-top: 4px;
          }
          input[type="text"] {
            flex: 1;
            background: var(--vscode-input-background, #1e1e1e);
            color: var(--vscode-input-foreground, #ccc);
            border: 1px solid var(--vscode-input-border, #3c3c3c);
            padding: 5px 8px;
            border-radius: 3px;
            font-size: 12px;
          }
          input[type="text"]:focus {
            outline: 1px solid var(--vscode-focusBorder, #007fd4);
          }

          .timeline-header {
            font-size: 11px;
            font-weight: 600;
            text-transform: uppercase;
            color: var(--vscode-descriptionForeground, #8c8c8c);
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-top: 4px;
          }
          .timeline {
            max-height: 240px;
            overflow-y: auto;
            font-family: var(--vscode-editor-font-family, monospace);
            font-size: 12px;
            display: flex;
            flex-direction: column;
            gap: 4px;
            background: rgba(0, 0, 0, 0.15);
            border: 1px solid var(--vscode-panel-border, #333);
            border-radius: 4px;
            padding: 8px;
          }
          .log-row {
            display: flex;
            gap: 8px;
            align-items: baseline;
            line-height: 1.4;
          }
          .ts {
            color: var(--vscode-descriptionForeground, #666);
            font-size: 11px;
            white-space: nowrap;
          }
          .actor-tag {
            font-weight: 600;
            color: var(--vscode-textLink-foreground, #3794ff);
          }
          .untrusted-note {
            margin: 2px 0 4px 20px;
            padding: 4px 10px;
            border-left: 3px solid var(--vscode-editorWarning-foreground, #cca700);
            background: rgba(204, 167, 0, 0.08);
            border-radius: 0 4px 4px 0;
            color: var(--vscode-descriptionForeground, #aaa);
            font-style: italic;
            font-size: 11px;
            line-height: 1.35;
          }
          .untrusted-tag {
            font-style: normal;
            font-weight: 700;
            color: var(--vscode-editorWarning-foreground, #cca700);
            margin-right: 6px;
            letter-spacing: 0.5px;
          }
        </style>
      </head>
      <body>
        <div class="header-bar">
          <div class="hub-meta">
            <img src="${iconUri}" alt="Robomate" style="width:20px; height:20px; border-radius:3px; object-fit:contain;" />
            <span id="hubName">Robomate Hub</span>
            <span class="status-tag offline" id="hubState">Disconnected</span>
            <span style="font-size:11px; color:var(--vscode-descriptionForeground);" id="runId"></span>
          </div>
          <div class="btn-group">
            <button id="openPrBtn" class="primary" title="Open Pull/Merge Request in Web Browser" style="display:none;">PR / MR ↗</button>
            <button id="refreshBtn" title="Refresh state">Refresh</button>
            <button id="reportBtn" title="Show operator report">Report</button>
            <button id="settingsBtn" title="Robomate Settings">Settings</button>
            <button id="abandonBtn" class="danger" title="Abandon run" style="display:none;">Abandon</button>
          </div>
        </div>

        <div class="cost-bar" id="costBar" style="display:none; background: rgba(0,0,0,0.18); border: 1px solid var(--vscode-panel-border, #333); border-radius: 4px; padding: 6px 12px; font-size: 11px; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
          <div style="display:flex; align-items:center; gap:12px;">
            <div><strong>Allocation:</strong> <span id="creditReadout">0.0 / 250 cr (0%)</span></div>
            <div style="color:var(--vscode-testing-iconPassed, #73c991);" id="cacheReadout">⚡ Prompt caching active</div>
          </div>
          <button id="exportCsvBtn" style="padding:2px 8px; font-size:11px;" title="Export run metrics to CSV">Export CSV</button>
        </div>

        <div class="agent-deck" id="agentDeck">
          <span class="pill">Waiting for Hub telemetry...</span>
        </div>

        <div class="escalation-card" id="escalationCard">
          <div class="escalation-header">
            <span>⚠ Operator Action Required (Question #<span id="qId"></span>)</span>
          </div>
          <p class="escalation-prompt" id="qPrompt"></p>
          <div class="options-list" id="qOptions"></div>
          <div class="guidance-box">
            <input type="text" id="qNote" placeholder="Optional operator guidance note for Alice..." />
            <button class="primary" id="submitBtn">Submit &amp; Resume</button>
          </div>
        </div>

        <div class="log-tab-bar">
          <div class="log-tab active" data-tab="timeline" id="tabTimeline">Hub Timeline</div>
          <div class="log-tab" data-tab="bob" id="tabBob">Bob (Implementer)</div>
          <div class="log-tab" data-tab="alice" id="tabAlice">Alice (Orchestrator)</div>
          <div class="log-tab" data-tab="charlie" id="tabCharlie">Charlie (Reviewer)</div>
          <div style="flex:1;"></div>
          <button id="openFollowTerminalBtn" title="Follow this log live in a VS Code terminal" style="padding:2px 8px; font-size:11px;">Follow in Terminal ↗</button>
          <label style="font-size:11px; cursor:pointer; display:inline-flex; align-items:center; gap:4px; margin-left:6px;">
            <input type="checkbox" id="autoScroll" checked /> Auto-scroll
          </label>
        </div>
        <div class="timeline" id="timeline">
          <div class="log-row"><span class="ts">--:--:--</span><span>[system] Initializing Robomate timeline listener...</span></div>
        </div>
        <div class="timeline" id="agentLogViewer" style="display:none;">
          <div class="log-row"><span class="ts">--:--:--</span><span>Loading agent log...</span></div>
        </div>

        <script>
          const vscode = acquireVsCodeApi();
          let activeQuestionId = null;
          let currentRunId = null;
          let currentTab = 'timeline';

          document.getElementById('refreshBtn').addEventListener('click', () => {
            vscode.postMessage({ type: 'refresh' });
          });
          document.getElementById('settingsBtn').addEventListener('click', () => {
            vscode.postMessage({ type: 'openSettings' });
          });
          document.getElementById('reportBtn').addEventListener('click', () => {
            vscode.postMessage({ type: 'openReport' });
          });
          document.getElementById('abandonBtn').addEventListener('click', () => {
            vscode.postMessage({ type: 'abandonRun', runId: currentRunId });
          });
          document.getElementById('exportCsvBtn').addEventListener('click', () => {
            vscode.postMessage({ type: 'exportCsv' });
          });

          document.getElementById('openFollowTerminalBtn').addEventListener('click', () => {
            const targetAgent = currentTab === 'timeline' ? 'bob' : currentTab;
            vscode.postMessage({ type: 'tailAgentLog', agentName: targetAgent });
          });

          document.querySelectorAll('.log-tab').forEach(tab => {
            tab.addEventListener('click', () => {
              document.querySelectorAll('.log-tab').forEach(t => t.classList.remove('active'));
              tab.classList.add('active');
              currentTab = tab.getAttribute('data-tab');
              switchTab(currentTab);
            });
          });

          function switchTab(tabId) {
            const timelineEl = document.getElementById('timeline');
            const agentLogEl = document.getElementById('agentLogViewer');
            if (tabId === 'timeline') {
              timelineEl.style.display = 'flex';
              agentLogEl.style.display = 'none';
            } else {
              timelineEl.style.display = 'none';
              agentLogEl.style.display = 'flex';
              agentLogEl.innerHTML = '<div class="log-row"><span class="ts">--:--:--</span><span>Fetching ' + escapeHtml(tabId) + ' log stream...</span></div>';
              vscode.postMessage({ type: 'getAgentLog', agentName: tabId });
            }
          }

          window.tailLog = function(agentName) {
            vscode.postMessage({ type: 'tailAgentLog', agentName });
          };
          window.openTerminal = function(agentName) {
            vscode.postMessage({ type: 'openAgentTerminal', agentName });
          };
          window.askAgent = function(agentName) {
            vscode.postMessage({ type: 'askAgent', agentName });
          };

          document.getElementById('submitBtn').addEventListener('click', () => {
            const checkedRadio = document.querySelector('input[name="operatorChoice"]:checked');
            const selectedOption = checkedRadio ? checkedRadio.value : '1';
            const note = document.getElementById('qNote').value;
            vscode.postMessage({
              type: 'answerQuestion',
              questionId: activeQuestionId,
              option: selectedOption,
              note
            });
          });

          window.addEventListener('message', (event) => {
            const msg = event.data;
            if (msg.type === 'stateUpdate') {
              renderStatus(msg.endpoint, msg.status, msg.questions, msg.tokenSummary);
              if (currentTab !== 'timeline') {
                vscode.postMessage({ type: 'getAgentLog', agentName: currentTab });
              }
            } else if (msg.type === 'timelineAppend') {
              appendRecords(msg.records);
            } else if (msg.type === 'agentLogData') {
              renderAgentLog(msg.agentName, msg.lines);
            }
          });

          function renderStatus(endpoint, status, questions, tokenSummary) {
            const hubNameEl = document.getElementById('hubName');
            const hubStateEl = document.getElementById('hubState');
            const runIdEl = document.getElementById('runId');
            const abandonBtn = document.getElementById('abandonBtn');
            const costBar = document.getElementById('costBar');
            const creditReadout = document.getElementById('creditReadout');
            const cacheReadout = document.getElementById('cacheReadout');

            if (tokenSummary && tokenSummary.totals) {
              const totals = tokenSummary.totals;
              const credits = totals.total_credits || 0.0;
              const cacheRead = totals.total_cache_read_tokens || 0;
              creditReadout.textContent = credits.toFixed(2) + ' / 250 cr (' + Math.round((credits / 250) * 100) + '%)';
              if (cacheRead > 0) {
                cacheReadout.textContent = '⚡ ' + cacheRead.toLocaleString() + ' cached tokens (~90% savings)';
              } else {
                cacheReadout.textContent = '⚡ Prompt caching active';
              }
              costBar.style.display = 'flex';
            } else {
              costBar.style.display = 'none';
            }

            const name = endpoint?.name || status?.name || 'Local Hub';
            const port = endpoint?.port || 8420;
            hubNameEl.textContent = name + ' (:' + port + ')';

            const rawState = status?.workflow?.status || (status ? 'idle' : 'offline');
            const state = rawState.toLowerCase();
            hubStateEl.textContent = rawState.toUpperCase();
            hubStateEl.className = 'status-tag ' + (state.includes('escalat') ? 'escalated' : state);

            currentRunId = status?.workflow?.run_id || status?.run_id || null;
            if (currentRunId) {
              runIdEl.textContent = 'Run: ' + currentRunId.substring(0, 16);
              abandonBtn.style.display = 'inline-flex';
            } else {
              runIdEl.textContent = '';
              abandonBtn.style.display = 'none';
            }

            const prBtn = document.getElementById('openPrBtn');
            const prUrl = status?.pr?.url;
            if (prUrl) {
              prBtn.style.display = 'inline-flex';
              const forgeLabel = status?.forge === 'gitlab' ? 'GitLab MR ↗' : (status?.forge === 'github' ? 'GitHub PR ↗' : 'PR / MR ↗');
              prBtn.textContent = forgeLabel;
              prBtn.onclick = () => {
                vscode.postMessage({ type: 'openInBrowser', url: prUrl });
              };
            } else {
              prBtn.style.display = 'none';
            }

            // Agents
            const deck = document.getElementById('agentDeck');
            const agents = status?.agents || [];
            if (agents.length === 0) {
              deck.innerHTML = '<span class="pill">No agents registered on this hub</span>';
            } else {
              deck.innerHTML = agents.map(a => {
                const role = a.standing_role || a.role || a.current_task_role || 'agent';
                const state = a.stalled ? 'stalled' : (a.alive ? (a.status || 'alive') : (a.status || a.life_state || 'idle'));
                const isBad = state === 'failed' || state === 'stalled';
                const cardClass = isBad ? state : (state === 'busy' ? 'busy' : 'alive');
                const waitTool = a.activity?.holding ? ' [' + escapeHtml(a.activity.holding) + ']' : (a.wait_profile?.tool ? ' [' + escapeHtml(a.wait_profile.tool) + ']' : '');
                
                let silenceStr = '';
                if (typeof a.activity?.silence_s === 'number' && a.activity.silence_s > 0) {
                  const s = Math.round(a.activity.silence_s);
                  silenceStr = s >= 60 ? Math.floor(s / 60) + 'm ' + (s % 60) + 's' : s + 's';
                }

                const noteHtml = a.latest_note 
                  ? '<div class="agent-note-box" title="' + escapeHtml(a.latest_note) + '"><strong>Latest Note:</strong> "' + escapeHtml(a.latest_note) + '"</div>' 
                  : '';

                const taskHtml = a.current_task
                  ? '<span style="font-family:monospace; font-size:10px;">Task: ' + escapeHtml(String(a.current_task).substring(0, 10)) + '...</span>'
                  : '<span style="font-size:10px;">No task held</span>';

                const harnessInfo = a.harness ? escapeHtml(a.harness) + (a.effort ? ' (' + escapeHtml(a.effort) + ')' : '') : '';

                return '<div class="agent-card ' + cardClass + '">' +
                  '<div class="agent-card-header">' +
                    '<div class="agent-name">' +
                      '<span>' + escapeHtml(a.name) + '</span>' +
                      '<span class="agent-role">(' + escapeHtml(role) + ')</span>' +
                    '</div>' +
                    '<span class="pill ' + (isBad ? state : (state === 'busy' ? 'busy' : 'alive')) + '">' +
                      escapeHtml(state) + waitTool +
                    '</span>' +
                  '</div>' +
                  '<div class="agent-meta-row">' +
                    taskHtml +
                    (silenceStr ? '<span>⏱ ' + silenceStr + ' silent</span>' : (harnessInfo ? '<span>' + harnessInfo + '</span>' : '')) +
                  '</div>' +
                  noteHtml +
                  '<div class="agent-card-actions">' +
                    '<button onclick="tailLog(\'' + escapeHtml(a.name) + '\')" title="Tail agent log in VS Code terminal">Follow Log</button>' +
                    '<button onclick="openTerminal(\'' + escapeHtml(a.name) + '\')" title="Resume in interactive terminal">Terminal</button>' +
                    '<button onclick="askAgent(\'' + escapeHtml(a.name) + '\')" title="Ask agent questions interactively">Ask</button>' +
                  '</div>' +
                '</div>';
              }).join('');
            }

            // Operator Question Escalation Card
            const card = document.getElementById('escalationCard');
            if (questions && questions.length > 0) {
              const q = questions[0];
              activeQuestionId = q.question_id;
              document.getElementById('qId').textContent = q.question_id;
              document.getElementById('qPrompt').textContent = q.question;

              const optionsContainer = document.getElementById('qOptions');
              optionsContainer.innerHTML = (q.options || []).map((opt, idx) => {
                const val = idx + 1;
                return '<label class="radio-label">' +
                  '<input type="radio" name="operatorChoice" value="' + val + '" ' + (idx === 0 ? 'checked' : '') + ' />' +
                  '<span><strong>Option ' + val + ':</strong> ' + escapeHtml(opt) + '</span>' +
                  '</label>';
              }).join('');

              card.classList.add('active');
            } else {
              card.classList.remove('active');
            }
          }

          function appendRecords(records) {
            const container = document.getElementById('timeline');
            for (const r of records) {
              const row = document.createElement('div');
              row.className = 'log-row';
              const time = r.ts ? r.ts.substring(11, 19) : '--:--:--';
              row.innerHTML = '<span class="ts">' + time + '</span>' +
                '<span class="actor-tag">[' + (r.actor || 'hub') + ']</span> ' +
                '<span>' + escapeHtml(r.label || '') + '</span>';
              container.appendChild(row);

              // Visual Isolation for Untrusted Agent Text (Anti-Prompt Injection)
              if (r.untrusted?.note) {
                const note = document.createElement('div');
                note.className = 'untrusted-note';
                note.innerHTML = '<span class="untrusted-tag">[UNTRUSTED AGENT TEXT]</span>' +
                  escapeHtml(r.untrusted.note);
                container.appendChild(note);
              }
            }

            const autoScroll = document.getElementById('autoScroll').checked;
            if (autoScroll) {
              container.scrollTop = container.scrollHeight;
            }
          }

          function renderAgentLog(agentName, lines) {
            const container = document.getElementById('agentLogViewer');
            container.innerHTML = '';
            if (!lines || lines.length === 0) {
              container.innerHTML = '<div class="log-row"><span class="ts">--:--:--</span><span>No log output recorded yet for ' + escapeHtml(agentName) + '</span></div>';
              return;
            }
            for (const line of lines) {
              const row = document.createElement('div');
              row.className = 'log-row';
              let text = line;
              let colorStyle = '';
              try {
                if (line.trim().startsWith('{')) {
                  const obj = JSON.parse(line.trim());
                  if (obj.item && obj.item.command) {
                    text = 'CALL exec ' + obj.item.command;
                  } else if (obj.item && obj.item.aggregated_output) {
                    const status = obj.item.status === 'completed' ? 'ok' : 'ERR';
                    text = status + ' [exec] ' + obj.item.aggregated_output.substring(0, 300);
                  } else if (obj.note) {
                    text = 'NOTE: ' + obj.note;
                  }
                }
              } catch {
                // Keep raw text
              }

              if (text.includes('CALL')) {
                colorStyle = 'color: #3794ff; font-weight:600;';
              } else if (text.includes('ok') || text.includes('completed')) {
                colorStyle = 'color: #73c991;';
              } else if (text.includes('ERR') || text.includes('failed')) {
                colorStyle = 'color: #ffa39e;';
              } else if (text.includes('NOTE') || text.includes('TEXT')) {
                colorStyle = 'color: #ffe58f; font-style:italic;';
              }

              row.innerHTML = '<span style="' + colorStyle + '">' + escapeHtml(text) + '</span>';
              container.appendChild(row);
            }
            const autoScroll = document.getElementById('autoScroll').checked;
            if (autoScroll) {
              container.scrollTop = container.scrollHeight;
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
}
