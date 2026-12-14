import * as vscode from 'vscode';
import { AgentRecord, HubEndpoint, HubStatusResult, OperatorQuestion, RobomateHubClient, discoverLocalHubs } from './hubClient';

export type HubTreeItemType = HubItem | RunInfoItem | AgentItem | QuestionItem;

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
  constructor(public readonly agent: any) {
    const role = agent.standing_role || agent.role || agent.current_task_role || 'agent';
    super(`${agent.name} (${role})`, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'agentItem';

    const lifeState = agent.stalled ? 'stalled' : (agent.alive ? 'alive' : (agent.status || agent.life_state || 'idle'));
    const waitTool = agent.activity?.holding ? ` [${agent.activity.holding}]` : (agent.wait_profile?.tool ? ` [${agent.wait_profile.tool}]` : '');
    this.description = `${lifeState}${waitTool}`;
    this.tooltip = `Role: ${role}\nState: ${lifeState}\nLast seen: ${agent.last_seen || 'recently'}`;

    if (lifeState === 'failed') {
      this.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'));
    } else if (lifeState === 'stalled') {
      this.iconPath = new vscode.ThemeIcon('clock', new vscode.ThemeColor('editorWarning.foreground'));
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
        items.push(new AgentItem(agent));
      }

      return items;
    }

    return [];
  }
}
