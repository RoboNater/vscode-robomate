import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs/promises';
import { EnterpriseForgeService, ForgeIssueSummary, JiraIssueSummary } from './forgeService';

export type TaskQueueTreeItem = CategoryItem | JiraTaskItem | ForgeTaskItem | StatementFileItem;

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
    this.tooltip = `${issue.key}: ${issue.summary}\nPriority: ${issue.priority}\nStatus: ${issue.status}\nParent: ${issue.parentKey || 'none'}${urlStr}`;

    if (issue.priority.toLowerCase() === 'high' || issue.priority.toLowerCase() === 'highest') {
      this.iconPath = new vscode.ThemeIcon('arrow-up', new vscode.ThemeColor('problemsWarningIcon.foreground'));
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
        url: issue.url
      }]
    };
  }
}

export class StatementFileItem extends vscode.TreeItem {
  constructor(public readonly fileUri: vscode.Uri) {
    const filename = path.basename(fileUri.fsPath);
    super(filename, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'statementFile';
    this.description = 'Local SOW Draft';
    this.tooltip = fileUri.fsPath;
    this.iconPath = new vscode.ThemeIcon('markdown');

    this.command = {
      command: 'robomate.openSowLauncher',
      title: 'Prepare Run from File',
      arguments: [{ key: filename.replace(/-statement\.md$/i, ''), summary: filename, filePath: fileUri.fsPath }]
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
          return this.cachedJiraIssues.map((issue) => new JiraTaskItem(issue));
        } catch {
          return [];
        }
      }

      if (element.categoryType === 'gitlab') {
        try {
          this.cachedGitLabIssues = await this.forgeService.fetchAssignedGitLabIssues();
          return this.cachedGitLabIssues.map((issue) => new ForgeTaskItem(issue));
        } catch {
          return [];
        }
      }

      if (element.categoryType === 'github') {
        try {
          this.cachedGitHubIssues = await this.forgeService.fetchAssignedGitHubIssues();
          return this.cachedGitHubIssues.map((issue) => new ForgeTaskItem(issue));
        } catch {
          return [];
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

        return items;
      }
    }

    return [];
  }
}
