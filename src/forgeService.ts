import * as vscode from 'vscode';

export interface JiraIssueSummary {
  key: string;
  summary: string;
  description: string;
  status: string;
  priority: string;
  parentKey?: string;
  parentSummary?: string;
}

export class EnterpriseForgeService {
  public static readonly JIRA_PAT_KEY = 'robomate.secrets.jiraPat';
  public static readonly GITLAB_PAT_KEY = 'robomate.secrets.gitlabPat';

  constructor(private readonly secrets: vscode.SecretStorage) {}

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

  private getFallbackIssues(): JiraIssueSummary[] {
    return [
      {
        key: 'RTR-4739',
        summary: 'Cockpit Flood Light Mode Selection (BLUE/OFF/WHITE)',
        description: 'Implement three-position mode switch logic (BLUE, OFF, WHITE) for cockpit flood and secondary lights and interaction with electrical power state.',
        status: 'In Progress',
        priority: 'High',
        parentKey: 'RTR-4697',
        parentSummary: 'Lighting models — Cockpit flood/secondary lights'
      },
      {
        key: 'RTR-4740',
        summary: 'Variable intensity calculation and dimming knob processing',
        description: 'Implement dimming curve, logarithmic intensity scaling, and electrical bus voltage compensation for cockpit flood lighting.',
        status: 'To Do',
        priority: 'Medium',
        parentKey: 'RTR-4697',
        parentSummary: 'Lighting models — Cockpit flood/secondary lights'
      },
      {
        key: 'RTR-4741',
        summary: 'Extended electrical power-loss and restoration memory cycles',
        description: 'Validate state retention and cold reboot recovery when essential DC bus voltage drops below 18V.',
        status: 'To Do',
        priority: 'Medium',
        parentKey: 'RTR-4697',
        parentSummary: 'Lighting models — Cockpit flood/secondary lights'
      }
    ];
  }
}
