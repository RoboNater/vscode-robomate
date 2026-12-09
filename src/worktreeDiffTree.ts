import * as vscode from 'vscode';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export class ChangedFileItem extends vscode.TreeItem {
  constructor(
    public readonly relativePath: string,
    public readonly baseUri: vscode.Uri,
    public readonly worktreeUri: vscode.Uri,
    public readonly statusCode: string
  ) {
    super(path.basename(relativePath), vscode.TreeItemCollapsibleState.None);
    const dir = path.dirname(relativePath);
    this.description = `${statusCode} • ${dir === '.' ? '' : dir}`;
    this.tooltip = `${relativePath} [Status: ${statusCode}]`;
    this.resourceUri = worktreeUri;

    if (statusCode.startsWith('M')) {
      this.iconPath = new vscode.ThemeIcon('file-code', new vscode.ThemeColor('gitDecoration.modifiedResourceForeground'));
    } else if (statusCode.startsWith('A')) {
      this.iconPath = new vscode.ThemeIcon('diff-added', new vscode.ThemeColor('gitDecoration.addedResourceForeground'));
    } else if (statusCode.startsWith('D')) {
      this.iconPath = new vscode.ThemeIcon('diff-removed', new vscode.ThemeColor('gitDecoration.deletedResourceForeground'));
    } else {
      this.iconPath = vscode.ThemeIcon.File;
    }

    this.command = {
      command: 'vscode.diff',
      title: 'Inspect Agent Diff',
      arguments: [
        baseUri,
        worktreeUri,
        `${path.basename(relativePath)} (Base ↔ Agent Worktree)`
      ]
    };
  }
}

export class WorktreeDiffProvider implements vscode.TreeDataProvider<ChangedFileItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<ChangedFileItem | undefined | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private worktreePath?: string;
  private baseBranch = 'HEAD';
  private agentName = 'bob';

  public setTargetWorktree(worktreePath: string, baseBranch = 'HEAD', agentName = 'bob'): void {
    this.worktreePath = worktreePath;
    this.baseBranch = baseBranch;
    this.agentName = agentName;
    this.refresh();
  }

  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  public getTreeItem(element: ChangedFileItem): vscode.TreeItem {
    return element;
  }

  public async getChildren(): Promise<ChangedFileItem[]> {
    if (!this.worktreePath) {
      return [];
    }

    try {
      // First try git diff against baseBranch
      let diffOutput = '';
      try {
        const res = await execFileAsync(
          'git',
          ['diff', '--name-status', this.baseBranch],
          { cwd: this.worktreePath }
        );
        diffOutput = res.stdout;
      } catch {
        // Fall back to git status --porcelain
        const res = await execFileAsync(
          'git',
          ['status', '--porcelain', '-u'],
          { cwd: this.worktreePath }
        );
        diffOutput = res.stdout;
      }

      const lines = diffOutput.trim().split('\n').filter(Boolean);
      const items: ChangedFileItem[] = [];

      for (const line of lines) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 2) {
          continue;
        }
        const statusCode = parts[0];
        const filePath = parts.slice(1).join(' ').trim();
        const worktreeFile = vscode.Uri.file(path.join(this.worktreePath, filePath));

        // Use git scheme for the base branch version or virtual document
        const baseFile = worktreeFile.with({
          scheme: 'git',
          query: JSON.stringify({ path: worktreeFile.fsPath, ref: this.baseBranch })
        });

        items.push(new ChangedFileItem(filePath, baseFile, worktreeFile, statusCode));
      }

      return items;
    } catch {
      return [];
    }
  }
}
