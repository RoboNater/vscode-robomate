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
  public static readonly GITHUB_PAT_KEY = 'robomate.secrets.githubPat';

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

    const githubToken = await vscode.window.showInputBox({
      title: 'Robomate: GitHub Personal Access Token',
      prompt: 'Enter your GitHub PAT (repo scope, optional if GitHub CLI gh is authenticated)',
      password: true,
      ignoreFocusOut: true
    });
    if (githubToken !== undefined && githubToken.trim().length > 0) {
      await this.secrets.store(EnterpriseForgeService.GITHUB_PAT_KEY, githubToken.trim());
    }

    vscode.window.showInformationMessage('Robomate corporate credentials saved securely to SecretStorage.');
  }

  public async getJiraPat(): Promise<string | undefined> {
    const fromSecret = await this.secrets.get(EnterpriseForgeService.JIRA_PAT_KEY);
    if (fromSecret?.trim()) {
      return fromSecret.trim();
    }
    const fromEnv =
      process.env.JIRA_PERSONAL_TOKEN ||
      process.env.JIRA_PAT ||
      process.env.JIRA_TOKEN ||
      process.env.JIRA_API_TOKEN;
    if (fromEnv?.trim()) {
      return fromEnv.trim();
    }
    const config = vscode.workspace.getConfiguration('robomate.integrations');
    const fromConfig = config.get<string>('jiraPat');
    if (fromConfig?.trim()) {
      return fromConfig.trim();
    }
    return undefined;
  }

  public async getGitLabPat(): Promise<string | undefined> {
    const fromSecret = await this.secrets.get(EnterpriseForgeService.GITLAB_PAT_KEY);
    if (fromSecret?.trim()) {
      return fromSecret.trim();
    }
    const fromEnv =
      process.env.GITLAB_PERSONAL_ACCESS_TOKEN ||
      process.env.GITLAB_TOKEN ||
      process.env.GITLAB_PAT;
    if (fromEnv?.trim()) {
      return fromEnv.trim();
    }
    const config = vscode.workspace.getConfiguration('robomate.integrations');
    const fromConfig = config.get<string>('gitlabPat');
    if (fromConfig?.trim()) {
      return fromConfig.trim();
    }
    return undefined;
  }

  public async getGitHubPat(): Promise<string | undefined> {
    const fromSecret = await this.secrets.get(EnterpriseForgeService.GITHUB_PAT_KEY);
    if (fromSecret?.trim()) {
      return fromSecret.trim();
    }
    const fromEnv =
      process.env.GITHUB_TOKEN ||
      process.env.GH_TOKEN ||
      process.env.GITHUB_PAT;
    if (fromEnv?.trim()) {
      return fromEnv.trim();
    }
    const config = vscode.workspace.getConfiguration('robomate.integrations');
    const fromConfig = config.get<string>('githubPat');
    if (fromConfig?.trim()) {
      return fromConfig.trim();
    }
    return undefined;
  }

  public async fetchAssignedJiraIssues(projectKey?: string): Promise<JiraIssueSummary[]> {
    const baseUrl = this.getJiraBaseUrl();
    const pat = await this.getJiraPat();

    if (!pat) {
      throw new Error('Jira PAT not configured. Please set JIRA_PERSONAL_TOKEN or run "Robomate: Configure Jira & Forge PATs".');
    }

    let jqlQuery = 'assignee = currentUser() AND resolution = Unresolved';
    if (projectKey && projectKey.trim()) {
      jqlQuery = `project = "${projectKey.trim()}" AND ${jqlQuery}`;
    }
    jqlQuery += ' ORDER BY updated DESC';

    const res = await fetch(
      `${baseUrl}/rest/api/2/search?jql=${encodeURIComponent(jqlQuery)}&maxResults=50&fields=summary,description,status,priority,parent,project,customfield_11500`,
      {
        headers: {
          Authorization: `Bearer ${pat}`,
          Accept: 'application/json'
        },
        signal: AbortSignal.timeout(8000)
      }
    );

    if (!res.ok) {
      throw new Error(`Jira DC API error HTTP ${res.status}: ${res.statusText}`);
    }

    const data = (await res.json()) as {
      issues?: Array<{
        key: string;
        fields: {
          summary?: string;
          description?: any;
          status?: { name: string };
          priority?: { name: string };
          parent?: { key: string; fields?: { summary?: string } };
          customfield_11500?: string;
        };
      }>;
    };

    if (!data.issues || !Array.isArray(data.issues)) {
      return [];
    }

    return data.issues.map((item) => {
      let desc = '';
      if (typeof item.fields?.description === 'string') {
        desc = item.fields.description;
      } else if (item.fields?.description && typeof item.fields.description === 'object') {
        try {
          desc = JSON.stringify(item.fields.description);
        } catch {
          desc = '';
        }
      }

      const parentKey =
        item.fields?.parent?.key ||
        (typeof item.fields?.customfield_11500 === 'string' ? item.fields.customfield_11500 : undefined);
      const parentSummary = item.fields?.parent?.fields?.summary;

      return {
        key: item.key,
        summary: item.fields?.summary || item.key,
        description: desc,
        status: item.fields?.status?.name || 'Open',
        priority: item.fields?.priority?.name || 'Medium',
        url: this.getJiraIssueUrl(item.key),
        parentKey,
        parentSummary
      };
    });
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
      throw new Error('GitLab PAT not configured. Please set GITLAB_PERSONAL_ACCESS_TOKEN or run "Robomate: Configure Jira & Forge PATs".');
    }

    const res = await fetch(`${baseUrl}/api/v4/issues?scope=assigned_to_me&state=opened&per_page=50`, {
      headers: {
        'PRIVATE-TOKEN': pat,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(8000)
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
      references?: { full?: string; relative?: string; short?: string };
    }>;

    if (!Array.isArray(data)) {
      return [];
    }

    return data.map((item) => ({
      key: item.references?.full || item.references?.relative || `GL#${item.iid}`,
      title: item.title,
      description: item.description || '',
      status: item.state === 'opened' ? 'Open' : item.state,
      forge: 'gitlab' as const,
      url: item.web_url,
      projectPath: item.references?.full ? item.references.full.split('#')[0] : undefined
    }));
  }

  public async fetchAssignedGitHubIssues(): Promise<ForgeIssueSummary[]> {
    // 1. Try gh CLI search first if authenticated
    try {
      const { exec } = await import('child_process');
      const { promisify } = await import('util');
      const execAsync = promisify(exec);
      const { stdout } = await execAsync(
        'gh search issues --assignee=@me --state=open --limit 25 --json number,title,body,state,url,repository',
        {
          timeout: 8000,
          windowsHide: true
        }
      );
      const items = JSON.parse(stdout) as Array<{
        number: number;
        title: string;
        body?: string;
        state: string;
        url: string;
        repository?: { nameWithOwner?: string };
      }>;
      if (Array.isArray(items)) {
        return items.map((i) => ({
          key: i.repository?.nameWithOwner ? `${i.repository.nameWithOwner}#${i.number}` : `#${i.number}`,
          title: i.title,
          description: i.body || '',
          status: i.state.toLowerCase() === 'open' ? 'Open' : i.state,
          forge: 'github' as const,
          url: i.url,
          projectPath: i.repository?.nameWithOwner
        }));
      }
    } catch {
      // gh CLI failed or not available, fallback to REST API
    }

    // 2. Try GitHub REST API with PAT
    const pat = await this.getGitHubPat();
    if (pat) {
      const baseUrl = this.getGitHubBaseUrl();
      const apiUrl = baseUrl === 'https://github.com' ? 'https://api.github.com' : `${baseUrl}/api/v3`;
      const res = await fetch(`${apiUrl}/user/issues?filter=assigned&state=open&per_page=25`, {
        headers: {
          Authorization: `Bearer ${pat}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'vscode-robomate'
        },
        signal: AbortSignal.timeout(8000)
      });
      if (res.ok) {
        const data = (await res.json()) as Array<{
          number: number;
          title: string;
          body?: string;
          state: string;
          html_url: string;
          repository?: { full_name?: string };
        }>;
        if (Array.isArray(data)) {
          return data.map((i) => ({
            key: i.repository?.full_name ? `${i.repository.full_name}#${i.number}` : `#${i.number}`,
            title: i.title,
            description: i.body || '',
            status: i.state.toLowerCase() === 'open' ? 'Open' : i.state,
            forge: 'github' as const,
            url: i.html_url,
            projectPath: i.repository?.full_name
          }));
        }
      }
    }

    throw new Error('GitHub not authenticated. Please run "gh auth login" or configure a GitHub PAT.');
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
