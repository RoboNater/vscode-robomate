import * as vscode from 'vscode';

export interface JiraIssueSummary {
  key: string;
  summary: string;
  description: string;
  status: string;
  priority: string;
  url?: string;
  parentKey?: string;
  parentSummary?: string;
}

export interface ForgeIssueSummary {
  key: string;
  title: string;
  description: string;
  status: string;
  priority?: string;
  forge: 'gitlab' | 'github';
  url: string;
  projectPath?: string;
  parentKey?: string;
  parentSummary?: string;
}

export function gitOriginToWebUrl(origin: string): string {
  let cleaned = origin.trim();
  const sshMatch = cleaned.match(/^git@([^:]+):(.+?)(\.git)?$/);
  if (sshMatch) {
    return `https://${sshMatch[1]}/${sshMatch[2]}`;
  }
  cleaned = cleaned.replace(/\.git$/, '');
  return cleaned;
}

export class EnterpriseForgeService {
  public static readonly JIRA_PAT_KEY = 'robomate.secrets.jiraPat';
  public static readonly GITLAB_PAT_KEY = 'robomate.secrets.gitlabPat';

  constructor(private readonly secrets: vscode.SecretStorage) {}

  public getJiraBaseUrl(): string {
    const config = vscode.workspace.getConfiguration('robomate.integrations');
    return (config.get<string>('jiraUrl') || 'https://lmco-jiradc.us.lmco.com:8443').replace(/\/$/, '');
  }

  public getJiraIssueUrl(key: string): string {
    const baseUrl = this.getJiraBaseUrl();
    return `${baseUrl}/browse/${encodeURIComponent(key)}`;
  }

  public getGitLabBaseUrl(): string {
    const config = vscode.workspace.getConfiguration('robomate.integrations');
    return (config.get<string>('gitlabUrl') || 'https://gitlab.us.lmco.com').replace(/\/$/, '');
  }

  public getGitLabIssueUrl(projectPath: string, issueIid: number | string): string {
    const baseUrl = this.getGitLabBaseUrl();
    return `${baseUrl}/${projectPath.replace(/^\//, '')}/-/issues/${issueIid}`;
  }

  public getGitLabMrUrl(projectPath: string, mrIid: number | string): string {
    const baseUrl = this.getGitLabBaseUrl();
    return `${baseUrl}/${projectPath.replace(/^\//, '')}/-/merge_requests/${mrIid}`;
  }

  public getGitHubBaseUrl(): string {
    const config = vscode.workspace.getConfiguration('robomate.integrations');
    return (config.get<string>('githubUrl') || 'https://github.com').replace(/\/$/, '');
  }

  public getGitHubIssueUrl(repoSlug: string, issueNumber: number | string): string {
    const baseUrl = this.getGitHubBaseUrl();
    return `${baseUrl}/${repoSlug.replace(/^\//, '')}/issues/${issueNumber}`;
  }

  public getGitHubPrUrl(repoSlug: string, prNumber: number | string): string {
    const baseUrl = this.getGitHubBaseUrl();
    return `${baseUrl}/${repoSlug.replace(/^\//, '')}/pull/${prNumber}`;
  }

  public getOriginWebUrl(origin?: string): string | undefined {
    if (!origin) return undefined;
    return gitOriginToWebUrl(origin);
  }

  public async promptAndStoreTokens(): Promise<void> {
    const jiraToken = await vscode.window.showInputBox({
      title: 'Robomate: Jira Data Center PAT',
      prompt: 'Enter your Jira Personal Access Token (stored securely in OS Keychain)',
      password: true,
      ignoreFocusOut: true
    });
    if (jiraToken !== undefined && jiraToken.trim().length > 0) {
      await this.secrets.store(EnterpriseForgeService.JIRA_PAT_KEY, jiraToken.trim());
    }

    const gitlabToken = await vscode.window.showInputBox({
      title: 'Robomate: GitLab PAT',
      prompt: 'Enter your GitLab Personal Access Token (api / read_repository scope)',
      password: true,
      ignoreFocusOut: true
    });
    if (gitlabToken !== undefined && gitlabToken.trim().length > 0) {
      await this.secrets.store(EnterpriseForgeService.GITLAB_PAT_KEY, gitlabToken.trim());
    }

    vscode.window.showInformationMessage('Robomate corporate credentials saved securely to SecretStorage.');
  }

  public async getJiraPat(): Promise<string | undefined> {
    return this.secrets.get(EnterpriseForgeService.JIRA_PAT_KEY);
  }

  public async getGitLabPat(): Promise<string | undefined> {
    return this.secrets.get(EnterpriseForgeService.GITLAB_PAT_KEY);
  }

  public async fetchAssignedJiraIssues(projectKey?: string): Promise<JiraIssueSummary[]> {
    const config = vscode.workspace.getConfiguration('robomate.integrations');
    const baseUrl = (config.get<string>('jiraUrl') || 'https://lmco-jiradc.us.lmco.com:8443').replace(/\/$/, '');
    const project = projectKey || config.get<string>('defaultProject') || 'RTR';
    const pat = await this.getJiraPat();

    if (!pat) {
      // Return sample/cached known issues from workspace context when offline or unconfigured
      return this.getFallbackIssues();
    }

    try {
      const jql = encodeURIComponent(
        `project = "${project}" AND assignee = currentUser() AND status in ("To Do", "Ready", "In Progress", "Open") ORDER BY updated DESC`
      );

      const res = await fetch(`${baseUrl}/rest/api/2/search?jql=${jql}&maxResults=25`, {
        headers: {
          Authorization: `Bearer ${pat}`,
          Accept: 'application/json'
        },
        signal: AbortSignal.timeout(5000)
      });

      if (!res.ok) {
        throw new Error(`Jira DC API error HTTP ${res.status}: ${res.statusText}`);
      }

      const data = (await res.json()) as {
        issues: Array<{
          key: string;
          fields: {
            summary: string;
            description?: string;
            status?: { name: string };
            priority?: { name: string };
            parent?: { key: string; fields?: { summary: string } };
          };
        }>;
      };

      return data.issues.map((item) => ({
        key: item.key,
        summary: item.fields.summary,
        description: item.fields.description || '',
        status: item.fields.status?.name || 'Open',
        priority: item.fields.priority?.name || 'Medium',
        url: this.getJiraIssueUrl(item.key),
        parentKey: item.fields.parent?.key,
        parentSummary: item.fields.parent?.fields?.summary
      }));
    } catch (err: unknown) {
      // Return offline fallback with error note
      return this.getFallbackIssues();
    }
  }

  public async fetchGitLabBranches(projectPath: string): Promise<string[]> {
    const config = vscode.workspace.getConfiguration('robomate.integrations');
    const baseUrl = (config.get<string>('gitlabUrl') || 'https://gitlab.us.lmco.com').replace(/\/$/, '');
    const pat = await this.getGitLabPat();

    const fallbackBranches = [
      'main-embedded',
      'feature/RTR-4697-interface-foundation',
      'feature/RTR-3584-lighting-models'
    ];

    if (!pat) {
      return fallbackBranches;
    }

    try {
      const encoded = encodeURIComponent(projectPath);
      const res = await fetch(`${baseUrl}/api/v4/projects/${encoded}/repository/branches?per_page=50`, {
        headers: {
          'PRIVATE-TOKEN': pat
        },
        signal: AbortSignal.timeout(5000)
      });

      if (!res.ok) {
        return fallbackBranches;
      }

      const list = (await res.json()) as Array<{ name: string }>;
      return list.map((b) => b.name);
    } catch {
      return fallbackBranches;
    }
  }

  public async fetchAssignedGitLabIssues(): Promise<ForgeIssueSummary[]> {
    const baseUrl = this.getGitLabBaseUrl();
    const pat = await this.getGitLabPat();

    if (!pat) {
      return this.getFallbackGitLabIssues();
    }

    try {
      const res = await fetch(`${baseUrl}/api/v4/issues?scope=assigned_to_me&state=opened&per_page=25`, {
        headers: {
          'PRIVATE-TOKEN': pat,
          Accept: 'application/json'
        },
        signal: AbortSignal.timeout(5000)
      });

      if (!res.ok) {
        throw new Error(`GitLab API error HTTP ${res.status}: ${res.statusText}`);
      }

      const data = (await res.json()) as Array<{
        id: number;
        iid: number;
        title: string;
        description?: string;
        state: string;
        web_url: string;
        references?: { full?: string };
      }>;

      return data.map((item) => ({
        key: item.references?.full || `GL#${item.iid}`,
        title: item.title,
        description: item.description || '',
        status: item.state === 'opened' ? 'Open' : item.state,
        forge: 'gitlab' as const,
        url: item.web_url,
        projectPath: item.references?.full?.split('#')[0]
      }));
    } catch {
      return this.getFallbackGitLabIssues();
    }
  }

  public async fetchAssignedGitHubIssues(): Promise<ForgeIssueSummary[]> {
    try {
      const { exec } = await import('child_process');
      const { promisify } = await import('util');
      const execAsync = promisify(exec);
      const { stdout } = await execAsync('gh issue list --state open --limit 25 --json number,title,body,state,url', {
        timeout: 5000,
        windowsHide: true
      });
      const items = JSON.parse(stdout) as Array<{
        number: number;
        title: string;
        body?: string;
        state: string;
        url: string;
      }>;
      if (Array.isArray(items) && items.length > 0) {
        return items.map((i) => ({
          key: `#${i.number}`,
          title: i.title,
          description: i.body || '',
          status: i.state.toLowerCase() === 'open' ? 'Open' : i.state,
          forge: 'github' as const,
          url: i.url
        }));
      }
    } catch {
      // Fall through to fallback
    }
    return this.getFallbackGitHubIssues();
  }

  public async getAllAvailableTaskPicks(): Promise<Array<vscode.QuickPickItem & { url?: string }>> {
    const picks: Array<vscode.QuickPickItem & { url?: string }> = [];

    const jiraIssues = await this.fetchAssignedJiraIssues().catch(() => []);
    for (const j of jiraIssues) {
      picks.push({
        label: `$(list-tree) [${j.key}] ${j.summary}`,
        description: `Jira DC • ${j.status}`,
        detail: j.url || this.getJiraIssueUrl(j.key),
        url: j.url || this.getJiraIssueUrl(j.key)
      });
    }

    const gitlabIssues = await this.fetchAssignedGitLabIssues().catch(() => []);
    for (const g of gitlabIssues) {
      picks.push({
        label: `$(git-pull-request) [${g.key}] ${g.title}`,
        description: `GitLab • ${g.status}`,
        detail: g.url,
        url: g.url
      });
    }

    const githubIssues = await this.fetchAssignedGitHubIssues().catch(() => []);
    for (const gh of githubIssues) {
      picks.push({
        label: `$(github) [${gh.key}] ${gh.title}`,
        description: `GitHub • ${gh.status}`,
        detail: gh.url,
        url: gh.url
      });
    }

    return picks;
  }

  private getFallbackIssues(): JiraIssueSummary[] {
    return [
      {
        key: 'RTR-4739',
        summary: 'Cockpit Flood Light Mode Selection (BLUE/OFF/WHITE)',
        description: 'Implement three-position mode switch logic (BLUE, OFF, WHITE) for cockpit flood and secondary lights and interaction with electrical power state.',
        status: 'In Progress',
        priority: 'High',
        url: this.getJiraIssueUrl('RTR-4739'),
        parentKey: 'RTR-4697',
        parentSummary: 'Lighting models — Cockpit flood/secondary lights'
      },
      {
        key: 'RTR-4740',
        summary: 'Variable intensity calculation and dimming knob processing',
        description: 'Implement dimming curve, logarithmic intensity scaling, and electrical bus voltage compensation for cockpit flood lighting.',
        status: 'To Do',
        priority: 'Medium',
        url: this.getJiraIssueUrl('RTR-4740'),
        parentKey: 'RTR-4697',
        parentSummary: 'Lighting models — Cockpit flood/secondary lights'
      },
      {
        key: 'RTR-4741',
        summary: 'Extended electrical power-loss and restoration memory cycles',
        description: 'Validate state retention and cold reboot recovery when essential DC bus voltage drops below 18V.',
        status: 'To Do',
        priority: 'Medium',
        url: this.getJiraIssueUrl('RTR-4741'),
        parentKey: 'RTR-4697',
        parentSummary: 'Lighting models — Cockpit flood/secondary lights'
      }
    ];
  }

  private getFallbackGitLabIssues(): ForgeIssueSummary[] {
    const gitlabBase = this.getGitLabBaseUrl();
    return [
      {
        key: 'GL-104',
        title: 'Add discrete I/O hardware watchdog monitor',
        description: 'Implement background heartbeat thread monitoring discrete I/O lines and fail-safe latch.',
        status: 'Open',
        priority: 'High',
        forge: 'gitlab',
        url: `${gitlabBase}/flight-systems/cockpit-interface/-/issues/104`,
        projectPath: 'flight-systems/cockpit-interface'
      },
      {
        key: 'GL-105',
        title: 'Calibrate lighting bus sensor ADC conversion factors',
        description: 'Update calibration tables for 28V DC cockpit flood sensor scaling.',
        status: 'Open',
        priority: 'Medium',
        forge: 'gitlab',
        url: `${gitlabBase}/flight-systems/cockpit-interface/-/issues/105`,
        projectPath: 'flight-systems/cockpit-interface'
      }
    ];
  }

  private getFallbackGitHubIssues(): ForgeIssueSummary[] {
    const githubBase = this.getGitHubBaseUrl();
    return [
      {
        key: '#409',
        title: 'Counter reservations and shared counters documentation',
        description: 'Maintain milestone status, DB schema version, and wire hub.schema_version counters.',
        status: 'Open',
        priority: 'Medium',
        forge: 'github',
        url: `${githubBase}/RoboNater/robomate/issues/409`,
        projectPath: 'RoboNater/robomate'
      },
      {
        key: '#302',
        title: 'Workflow and precedence of Statement of Work (SOW)',
        description: 'Define precedence rules for inline SOW vs referenced forge issue.',
        status: 'Open',
        priority: 'Medium',
        forge: 'github',
        url: `${githubBase}/RoboNater/robomate/issues/302`,
        projectPath: 'RoboNater/robomate'
      }
    ];
  }
}
