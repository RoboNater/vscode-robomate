import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs/promises';
import { EnterpriseForgeService, ForgeIssueSummary, JiraIssueSummary } from './forgeService';

export type TaskQueueTreeItem =
  | CategoryItem
  | JiraTaskItem
  | ForgeTaskItem
  | StatementFileItem
  | EmptyQueueItem
  | ActionQueueItem;

export class EmptyQueueItem extends vscode.TreeItem {
  constructor(public readonly message: string = 'No assigned issues') {
    super(message, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'emptyQueueItem';
    this.iconPath = new vscode.ThemeIcon('check', new vscode.ThemeColor('disabledForeground'));
    this.tooltip = message;
  }
}

export class ActionQueueItem extends vscode.TreeItem {
  constructor(
    public readonly message: string,
    public readonly actionLabel?: string,
    command?: vscode.Command,
    isWarning = false
  ) {
    super(message, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'actionQueueItem';
    this.description = actionLabel;
    this.tooltip = message;
    if (isWarning) {
      this.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground'));
    } else {
      this.iconPath = new vscode.ThemeIcon('info', new vscode.ThemeColor('textLink.foreground'));
    }
    if (command) {
      this.command = command;
    }
  }
}

export class CategoryItem extends vscode.TreeItem {
  constructor(
    public readonly labelText: string,
    public readonly categoryType: 'jira' | 'gitlab' | 'github' | 'drafts'
  ) {
    super(labelText, vscode.TreeItemCollapsibleState.Expanded);
    this.contextValue = categoryType === 'drafts' ? 'categoryItemDrafts' : 'categoryItem';
    if (categoryType === 'jira') {
      this.iconPath = new vscode.ThemeIcon('list-tree');
    } else if (categoryType === 'gitlab') {
      this.iconPath = new vscode.ThemeIcon('git-pull-request');
    } else if (categoryType === 'github') {
      this.iconPath = new vscode.ThemeIcon('github');
    } else {
      this.iconPath = new vscode.ThemeIcon('file-text');
    }
  }
}

export class JiraTaskItem extends vscode.TreeItem {
  constructor(public readonly issue: JiraIssueSummary) {
    super(`[${issue.key}] ${issue.summary}`, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'jiraIssue';
    this.description = issue.status;
    const urlStr = issue.url ? `\nURL: ${issue.url}` : '';
    const parentStr = issue.parentKey ? `\nParent: ${issue.parentKey}` : '';
    this.tooltip = `${issue.key}: ${issue.summary}\nPriority: ${issue.priority}\nStatus: ${issue.status}${parentStr}${urlStr}`;

    const p = (issue.priority || '').toLowerCase();
    if (p === 'high' || p === 'highest') {
      this.iconPath = new vscode.ThemeIcon('arrow-up', new vscode.ThemeColor('problemsWarningIcon.foreground'));
    } else if (p === 'low' || p === 'lowest' || p === 'minor') {
      this.iconPath = new vscode.ThemeIcon('arrow-down', new vscode.ThemeColor('disabledForeground'));
    } else {
      this.iconPath = new vscode.ThemeIcon('issue-opened');
    }

    this.command = {
      command: 'robomate.openSowLauncher',
      title: 'Prepare Run (SOW)',
      arguments: [issue]
    };
  }
}

export class ForgeTaskItem extends vscode.TreeItem {
  constructor(public readonly issue: ForgeIssueSummary) {
    super(`[${issue.key}] ${issue.title}`, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'forgeIssue';
    this.description = issue.status;
    this.tooltip = `${issue.key}: ${issue.title}\nForge: ${issue.forge.toUpperCase()}\nStatus: ${issue.status}\nURL: ${issue.url}`;

    if (issue.forge === 'github') {
      this.iconPath = new vscode.ThemeIcon('github');
    } else {
      this.iconPath = new vscode.ThemeIcon('git-pull-request');
    }

    this.command = {
      command: 'robomate.openSowLauncher',
      title: 'Prepare Run (SOW)',
      arguments: [{
        key: issue.key,
        summary: issue.title,
        description: issue.description,
        status: issue.status,
        url: issue.url,
        forge: issue.forge,
        repository: issue.projectPath
      }]
    };
  }
}

export class StatementFileItem extends vscode.TreeItem {
  constructor(public readonly fileUri: vscode.Uri) {
    const filename = path.basename(fileUri.fsPath);
    super(filename, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'statementFile';
    const folder = path.basename(path.dirname(fileUri.fsPath));
    this.description = folder;
    this.tooltip = fileUri.fsPath;
    this.iconPath = new vscode.ThemeIcon('markdown');

    this.command = {
      command: 'robomate.openSowLauncher',
      title: 'Prepare Run from File',
      arguments: [{ filePath: fileUri.fsPath }]
    };
  }
}

export class TaskQueueTreeProvider implements vscode.TreeDataProvider<TaskQueueTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<TaskQueueTreeItem | undefined | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private cachedJiraIssues: JiraIssueSummary[] = [];
  private cachedGitLabIssues: ForgeIssueSummary[] = [];
  private cachedGitHubIssues: ForgeIssueSummary[] = [];

  constructor(private readonly forgeService: EnterpriseForgeService) {}

  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  public getTreeItem(element: TaskQueueTreeItem): vscode.TreeItem {
    return element;
  }

  public async getChildren(element?: TaskQueueTreeItem): Promise<TaskQueueTreeItem[]> {
    if (!element) {
      return [
        new CategoryItem('Assigned to Me (Jira DC)', 'jira'),
        new CategoryItem('Assigned to Me (GitLab)', 'gitlab'),
        new CategoryItem('Assigned to Me (GitHub)', 'github'),
        new CategoryItem('Statement Drafts (*-statement.md)', 'drafts')
      ];
    }

    if (element instanceof CategoryItem) {
      if (element.categoryType === 'jira') {
        try {
          this.cachedJiraIssues = await this.forgeService.fetchAssignedJiraIssues();
          if (this.cachedJiraIssues.length === 0) {
            return [new EmptyQueueItem('No issues assigned in Jira')];
          }
          return this.cachedJiraIssues.map((issue) => new JiraTaskItem(issue));
        } catch (err: any) {
          const msg = err.message || 'Failed to fetch Jira issues';
          return [
            new ActionQueueItem(
              msg,
              'Configure PAT',
              { command: 'robomate.configureTokens', title: 'Configure Jira PAT' },
              true
            )
          ];
        }
      }

      if (element.categoryType === 'gitlab') {
        try {
          this.cachedGitLabIssues = await this.forgeService.fetchAssignedGitLabIssues();
          if (this.cachedGitLabIssues.length === 0) {
            return [new EmptyQueueItem('No issues assigned in GitLab')];
          }
          return this.cachedGitLabIssues.map((issue) => new ForgeTaskItem(issue));
        } catch (err: any) {
          const msg = err.message || 'Failed to fetch GitLab issues';
          return [
            new ActionQueueItem(
              msg,
              'Configure PAT',
              { command: 'robomate.configureTokens', title: 'Configure GitLab PAT' },
              true
            )
          ];
        }
      }

      if (element.categoryType === 'github') {
        try {
          this.cachedGitHubIssues = await this.forgeService.fetchAssignedGitHubIssues();
          if (this.cachedGitHubIssues.length === 0) {
            return [new EmptyQueueItem('No issues assigned in GitHub')];
          }
          return this.cachedGitHubIssues.map((issue) => new ForgeTaskItem(issue));
        } catch (err: any) {
          const msg = err.message || 'Failed to fetch GitHub issues';
          return [
            new ActionQueueItem(
              msg,
              'Configure Token',
              { command: 'robomate.configureTokens', title: 'Configure GitHub Token' },
              true
            )
          ];
        }
      }

      if (element.categoryType === 'drafts') {
        const items: StatementFileItem[] = [];
        const folders = vscode.workspace.workspaceFolders || [];
        for (const folder of folders) {
          try {
            const files = await fs.readdir(folder.uri.fsPath);
            for (const f of files) {
              if (f.toLowerCase().includes('statement') && f.endsWith('.md')) {
                items.push(new StatementFileItem(vscode.Uri.file(path.join(folder.uri.fsPath, f))));
              }
            }
          } catch {
            // Ignore readdir failures
          }
        }

        // Also check C:\workspace parent directory if on Windows
        if (process.platform === 'win32') {
          try {
            const workspaceRoot = 'C:\\workspace';
            const files = await fs.readdir(workspaceRoot);
            for (const f of files) {
              if (f.toLowerCase().includes('statement') && f.endsWith('.md')) {
                const fullPath = path.join(workspaceRoot, f);
                if (!items.some((i) => i.fileUri.fsPath === fullPath)) {
                  items.push(new StatementFileItem(vscode.Uri.file(fullPath)));
                }
              }
            }
          } catch {
            // Ignore
          }
        }

        if (items.length === 0) {
          return [
            new ActionQueueItem('No SOW draft files found (*-statement.md)', 'Create SOW Draft', {
              command: 'robomate.createSowDraft',
              title: 'Create SOW Draft File'
            })
          ];
        }

        return items;
      }
    }

    return [];
  }
}
