import * as vscode from 'vscode';
import { AgentRecord, HubEndpoint, HubStatusResult, OperatorQuestion, RobomateHubClient, discoverLocalHubs } from './hubClient';

export type HubTreeItemType = HubItem | RunInfoItem | AgentItem | QuestionItem | AgentDetailItem;

export class AgentDetailItem extends vscode.TreeItem {
  constructor(label: string, description?: string, icon?: string, tooltip?: string, command?: vscode.Command) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'agentDetailItem';
    this.description = description;
    this.tooltip = tooltip || (description ? `${label}: ${description}` : label);
    if (icon) {
      this.iconPath = new vscode.ThemeIcon(icon);
    }
    if (command) {
      this.command = command;
    }
  }
}

export class HubItem extends vscode.TreeItem {
  constructor(
    public readonly endpoint: HubEndpoint,
    public readonly status?: HubStatusResult,
    public readonly questions: OperatorQuestion[] = []
  ) {
    super(endpoint.name || 'unnamed', vscode.TreeItemCollapsibleState.Expanded);
    this.contextValue = status ? 'hubItemActive' : 'hubItemOffline';

    const portStr = endpoint.port ? `:${endpoint.port}` : '';
    const stateStr = status?.workflow?.status?.toUpperCase() || (status ? 'IDLE' : 'OFFLINE');
    this.description = `${portStr} • ${stateStr}`;

    if (stateStr === 'ESCALATED' || questions.length > 0) {
      this.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground'));
      this.tooltip = `Hub ${endpoint.name}: Escalated (${questions.length} question(s) waiting)`;
    } else if (stateStr === 'ACTIVE') {
      this.iconPath = new vscode.ThemeIcon('pass', new vscode.ThemeColor('testing.iconPassed'));
      this.tooltip = `Hub ${endpoint.name}: Active run ${status?.workflow?.run_id || ''}`;
    } else if (stateStr === 'OFFLINE') {
      this.iconPath = new vscode.ThemeIcon('circle-slash', new vscode.ThemeColor('disabledForeground'));
      this.tooltip = `Hub ${endpoint.name} (${endpoint.url}) is offline.\nUse the inline Play button to start it, or Trash to forget.`;
    } else {
      this.iconPath = new vscode.ThemeIcon('server-process');
      this.tooltip = `Hub ${endpoint.name} (${endpoint.url})`;
    }
  }
}

export class RunInfoItem extends vscode.TreeItem {
  constructor(public readonly status: HubStatusResult) {
    const runId = status.workflow?.run_id || status.run_id || 'no active run';
    super(`Run: ${runId}`, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'runInfoItem';

    const headline = status.workflow?.headline || 'No headline';
    this.description = status.workflow?.status || '';
    let tip = `${headline}\nForge: ${status.forge || 'unknown'}\nDefault Branch: ${status.default_branch || 'main'}`;
    if (status.pr?.url) {
      tip += `\nPR/MR: ${status.pr.url}`;
      this.command = {
        command: 'robomate.openInBrowser',
        title: 'Open PR/MR in Browser',
        arguments: [status.pr.url]
      };
    }
    this.tooltip = tip;
    this.iconPath = new vscode.ThemeIcon('git-pull-request');
  }
}

export class QuestionItem extends vscode.TreeItem {
  constructor(
    public readonly endpoint: HubEndpoint,
    public readonly question: OperatorQuestion
  ) {
    super(`Question #${question.question_id}: ${question.actor || 'Alice'}`, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'questionItem';
    this.description = 'Action Required';
    this.tooltip = `${question.question}\nOptions: ${(question.options || []).join(' | ')}`;
    this.iconPath = new vscode.ThemeIcon('alert', new vscode.ThemeColor('editorWarning.foreground'));

    this.command = {
      command: 'robomate.answerEscalation',
      title: 'Answer Question',
      arguments: [endpoint, question]
    };
  }
}

export class AgentItem extends vscode.TreeItem {
  constructor(
    public readonly agent: any,
    public readonly endpoint?: HubEndpoint,
    public readonly status?: HubStatusResult
  ) {
    const role = agent.standing_role || agent.role || agent.current_task_role || 'agent';
    super(`${agent.name} (${role})`, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'agentItem';

    const lifeState = agent.stalled ? 'stalled' : (agent.alive ? 'alive' : (agent.status || agent.life_state || 'idle'));
    const waitTool = agent.activity?.holding ? ` [${agent.activity.holding}]` : (agent.wait_profile?.tool ? ` [${agent.wait_profile.tool}]` : '');
    
    // Add silence duration if agent is active
    let silenceStr = '';
    if (typeof agent.activity?.silence_s === 'number' && agent.activity.silence_s > 0) {
      const s = Math.round(agent.activity.silence_s);
      silenceStr = s >= 60 ? ` • ${Math.floor(s / 60)}m ${s % 60}s` : ` • ${s}s`;
    }
    this.description = `${lifeState}${waitTool}${silenceStr}`;

    const lines: string[] = [
      `Agent: ${agent.name} (${role})`,
      `State: ${lifeState}${waitTool}`,
      agent.harness ? `Harness: ${agent.harness}${agent.effort ? ` (${agent.effort} effort)` : ''}` : '',
      typeof agent.activity?.silence_s === 'number' ? `Silence: ${Math.round(agent.activity.silence_s)}s` : '',
      agent.current_task ? `Current Task: ${agent.current_task}` : '',
      agent.latest_note ? `Latest Note:\n"${agent.latest_note}"` : '',
      agent.session_log ? `Session Log: ${agent.session_log}` : ''
    ].filter(Boolean);
    this.tooltip = lines.join('\n');

    if (lifeState === 'failed') {
      this.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'));
    } else if (lifeState === 'stalled') {
      this.iconPath = new vscode.ThemeIcon('clock', new vscode.ThemeColor('editorWarning.foreground'));
    } else if (lifeState === 'busy') {
      this.iconPath = new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('testing.iconPassed'));
    } else if (lifeState === 'alive' || lifeState === 'idle') {
      this.iconPath = new vscode.ThemeIcon('account', new vscode.ThemeColor('testing.iconPassed'));
    } else {
      this.iconPath = new vscode.ThemeIcon('account');
    }
  }
}

export class ActiveHubsTreeProvider implements vscode.TreeDataProvider<HubTreeItemType> {
  private _onDidChangeTreeData = new vscode.EventEmitter<HubTreeItemType | undefined | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private cachedHubs: { endpoint: HubEndpoint; client: RobomateHubClient; status?: HubStatusResult; questions: OperatorQuestion[] }[] = [];

  constructor() {}

  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  public getTreeItem(element: HubTreeItemType): vscode.TreeItem {
    return element;
  }

  public async getHubs(): Promise<Array<{ endpoint: HubEndpoint; client: RobomateHubClient; status?: HubStatusResult; questions: OperatorQuestion[] }>> {
    const endpoints = await discoverLocalHubs();
    const result: Array<{ endpoint: HubEndpoint; client: RobomateHubClient; status?: HubStatusResult; questions: OperatorQuestion[] }> = [];

    for (const ep of endpoints) {
      const client = new RobomateHubClient(ep);
      let status: HubStatusResult | undefined;
      let questions: OperatorQuestion[] = [];
      try {
        status = await client.getStatus();
      } catch {
        // Hub offline or unreachable
      }
      try {
        const qRes = await client.getOpenQuestions();
        questions = qRes.questions || [];
      } catch {
        // Questions call failed
      }
      result.push({ endpoint: ep, client, status, questions });
    }

    this.cachedHubs = result;
    return result;
  }

  public async getChildren(element?: HubTreeItemType): Promise<HubTreeItemType[]> {
    if (!element) {
      const hubs = await this.getHubs();
      if (hubs.length === 0) {
        const emptyItem = new vscode.TreeItem('No active Robomate hubs (Click to start)');
        emptyItem.iconPath = new vscode.ThemeIcon('play');
        emptyItem.tooltip = 'Click to start a hub with "robomate up"';
        emptyItem.command = {
          command: 'robomate.startHub',
          title: 'Start Robomate Hub'
        };
        return [emptyItem as unknown as HubTreeItemType];
      }
      return hubs.map((h) => new HubItem(h.endpoint, h.status, h.questions));
    }

    if (element instanceof HubItem) {
      const hubData = this.cachedHubs.find((h) => h.endpoint.url === element.endpoint.url);
      if (!hubData || !hubData.status) {
        return [];
      }

      const items: HubTreeItemType[] = [];

      // 1. Questions first if any
      for (const q of hubData.questions) {
        items.push(new QuestionItem(hubData.endpoint, q));
      }

      // 2. Run info
      items.push(new RunInfoItem(hubData.status));

      // 3. Agents
      const agents = hubData.status.agents || [];
      for (const agent of agents) {
        items.push(new AgentItem(agent, hubData.endpoint, hubData.status));
      }

      return items;
    }

    if (element instanceof AgentItem) {
      const agent = element.agent;
      const details: AgentDetailItem[] = [];

      // Latest progress note
      if (agent.latest_note) {
        details.push(
          new AgentDetailItem(
            'Latest Note',
            agent.latest_note,
            'note',
            `Progress Note:\n${agent.latest_note}`
          )
        );
      }

      // Current task
      if (agent.current_task) {
        details.push(
          new AgentDetailItem(
            'Task',
            String(agent.current_task).substring(0, 16) + '...',
            'checklist',
            `Task ID: ${agent.current_task}`
          )
        );
      }

      // Tool activity & silence timer
      const act = agent.activity;
      if (act) {
        const lastCall = act.last_call || act.holding || 'idle';
        const silence = typeof act.silence_s === 'number' ? `${Math.round(act.silence_s)}s` : '';
        details.push(
          new AgentDetailItem(
            'Activity',
            silence ? `${lastCall} (${silence} silent)` : lastCall,
            'pulse',
            `Last call: ${lastCall}\nSilence: ${silence || '0s'}\nHeartbeat: ${Math.round(act.heartbeat_age_s || 0)}s ago`
          )
        );
      }

      // Harness info
      if (agent.harness) {
        const modelStr = agent.model && agent.model !== 'unknown' ? ` • ${agent.model}` : '';
        const effortStr = agent.effort ? ` (${agent.effort})` : '';
        details.push(
          new AgentDetailItem(
            'Harness',
            `${agent.harness}${modelStr}${effortStr}`,
            'gear'
          )
        );
      }

      // Action: Follow Log
      details.push(
        new AgentDetailItem(
          'Follow Log in Terminal',
          'Live view-agent-log stream',
          'output',
          'Open live colorized terminal following this agent\'s logs',
          {
            command: 'robomate.tailAgentLog',
            title: 'Follow Log in Terminal',
            arguments: [element]
          }
        )
      );

      // Action: Resume in Interactive Terminal
      details.push(
        new AgentDetailItem(
          'Resume in Terminal',
          'agent-launcher --interactive',
          'terminal',
          'Resume this agent session in an interactive terminal',
          {
            command: 'robomate.openAgentTerminal',
            title: 'Resume in Terminal',
            arguments: [element]
          }
        )
      );

      // Action: Ask Agent (Q&A)
      details.push(
        new AgentDetailItem(
          'Ask Agent (Q&A)',
          'agent-launcher ask',
          'comment-discussion',
          'Interrogate this agent without hub tool permissions',
          {
            command: 'robomate.askAgent',
            title: 'Ask Agent (Q&A)',
            arguments: [element]
          }
        )
      );

      return details;
    }

    return [];
  }
}
