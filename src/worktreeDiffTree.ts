import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export function getGitExecutable(): string {
  if (process.platform === 'win32') {
    const candidates = [
      'C:/Program Files/Git/cmd/git.exe',
      'C:/Program Files/Git/bin/git.exe',
      'C:/Program Files/Git/mingw64/bin/git.exe',
      'C:\\Program Files\\Git\\cmd\\git.exe',
      'C:\\Program Files\\Git\\bin\\git.exe'
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        return c;
      }
    }
  }
  return 'git';
}

export class RobomateGitContentProvider implements vscode.TextDocumentContentProvider {
  public static readonly scheme = 'robomate-git';

  private _onDidChange = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this._onDidChange.event;

  public refresh(uri: vscode.Uri): void {
    this._onDidChange.fire(uri);
  }

  public async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    if (uri.authority === 'empty') {
      return '';
    }

    try {
      const params = new URLSearchParams(uri.query);
      const cwd = params.get('cwd');
      const ref = params.get('ref') || 'HEAD';
      // Normalize path to strip leading slash and convert backslashes
      const filePath = uri.path.replace(/^\//, '').replace(/\\/g, '/');

      if (!cwd || !filePath) {
        return '';
      }

      const gitBin = getGitExecutable();

      // First try git show <ref>:<filePath>
      try {
        const { stdout } = await execFileAsync(gitBin, ['show', `${ref}:${filePath}`], { cwd });
        return stdout;
      } catch {
        // Fallback to git show HEAD:<filePath>
        const { stdout } = await execFileAsync(gitBin, ['show', `HEAD:${filePath}`], { cwd });
        return stdout;
      }
    } catch {
      return '';
    }
  }
}

export class ChangedFileItem extends vscode.TreeItem {
  constructor(
    public readonly relativePath: string,
    public readonly leftUri: vscode.Uri,
    public readonly rightUri: vscode.Uri,
    public readonly statusCode: string
  ) {
    super(path.basename(relativePath), vscode.TreeItemCollapsibleState.None);
    const dir = path.dirname(relativePath).replace(/\\/g, '/');
    this.description = `${statusCode} • ${dir === '.' ? '' : dir}`;
    this.tooltip = `${relativePath} [Status: ${statusCode}]`;
    this.contextValue = 'changedFileItem';
    this.resourceUri = rightUri;

    if (statusCode.startsWith('M')) {
      this.iconPath = new vscode.ThemeIcon('file-code', new vscode.ThemeColor('gitDecoration.modifiedResourceForeground'));
    } else if (statusCode.startsWith('A') || statusCode === '??') {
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
        leftUri,
        rightUri,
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
    if (!this.worktreePath || !fs.existsSync(this.worktreePath)) {
      return [];
    }

    const gitBin = getGitExecutable();

    try {
      // First try git diff against baseBranch
      let diffOutput = '';
      try {
        const res = await execFileAsync(
          gitBin,
          ['diff', '--name-status', this.baseBranch],
          { cwd: this.worktreePath }
        );
        diffOutput = res.stdout;
      } catch {
        // Fall back to git status --porcelain
        const res = await execFileAsync(
          gitBin,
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
        const rawFilePath = parts.slice(1).join(' ').trim();
        const normFilePath = rawFilePath.replace(/\\/g, '/');
        const localFsPath = path.join(this.worktreePath, normFilePath);

        let leftUri: vscode.Uri;
        let rightUri: vscode.Uri;

        if (statusCode.startsWith('A') || statusCode === '??') {
          // Added: Left side is empty virtual doc, right side is actual file
          leftUri = vscode.Uri.from({
            scheme: RobomateGitContentProvider.scheme,
            authority: 'empty',
            path: `/${normFilePath}`
          });
          rightUri = vscode.Uri.file(localFsPath);
        } else if (statusCode.startsWith('D')) {
          // Deleted: Left side is git base, right side is empty virtual doc
          const query = new URLSearchParams({
            cwd: this.worktreePath,
            ref: this.baseBranch
          }).toString();
          leftUri = vscode.Uri.from({
            scheme: RobomateGitContentProvider.scheme,
            authority: 'base',
            path: `/${normFilePath}`,
            query
          });
          rightUri = vscode.Uri.from({
            scheme: RobomateGitContentProvider.scheme,
            authority: 'empty',
            path: `/${normFilePath}`
          });
        } else {
          // Modified: Left side is git base, right side is actual file on disk
          const query = new URLSearchParams({
            cwd: this.worktreePath,
            ref: this.baseBranch
          }).toString();
          leftUri = vscode.Uri.from({
            scheme: RobomateGitContentProvider.scheme,
            authority: 'base',
            path: `/${normFilePath}`,
            query
          });
          rightUri = vscode.Uri.file(localFsPath);
        }

        items.push(new ChangedFileItem(normFilePath, leftUri, rightUri, statusCode));
      }

      return items;
    } catch {
      return [];
    }
  }
}
