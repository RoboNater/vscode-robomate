import { execFile } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs/promises';
import * as path from 'path';

const execFileAsync = promisify(execFile);

export interface EnvironmentCheckResult {
  id: string;
  title: string;
  status: 'passed' | 'warning' | 'failed';
  message: string;
  fixSuggestion?: string;
}

export async function runPreFlightChecks(workspaceDir?: string): Promise<EnvironmentCheckResult[]> {
  const results: EnvironmentCheckResult[] = [];
  const dir = workspaceDir || process.cwd();

  // 1. Check Git worktree cleanliness
  try {
    const { stdout } = await execFileAsync('git', ['status', '--porcelain', '-u'], { cwd: dir });
    const dirty = stdout.trim().length > 0;
    if (dirty) {
      const lineCount = stdout.trim().split('\n').length;
      results.push({
        id: 'git_clean',
        title: 'Git Worktree Cleanliness',
        status: 'warning',
        message: `Worktree has ${lineCount} uncommitted or untracked changes.`,
        fixSuggestion: 'Commit or stash changes before starting autonomous agent run.'
      });
    } else {
      results.push({
        id: 'git_clean',
        title: 'Git Worktree Cleanliness',
        status: 'passed',
        message: 'Base git worktree is clean.'
      });
    }
  } catch {
    results.push({
      id: 'git_clean',
      title: 'Git Repository Status',
      status: 'warning',
      message: 'Not inside a git repository or git command unavailable.',
      fixSuggestion: 'Ensure git is installed and workspace is a valid repository.'
    });
  }

  // 2. Check Docker / DevContainer availability
  let hasDevContainer = false;
  try {
    const devContainerPath = path.join(dir, '.devcontainer', 'devcontainer.json');
    await fs.access(devContainerPath);
    hasDevContainer = true;
  } catch {
    // Check parent or sibling
  }

  let dockerAvailable = false;
  try {
    await execFileAsync('docker', ['--version']);
    dockerAvailable = true;
  } catch {
    dockerAvailable = false;
  }

  if (hasDevContainer && dockerAvailable) {
    results.push({
      id: 'devcontainer_ready',
      title: 'Docker DevContainer Ready',
      status: 'passed',
      message: 'DevContainer configuration and Docker daemon detected.'
    });
  } else if (hasDevContainer && !dockerAvailable) {
    results.push({
      id: 'devcontainer_ready',
      title: 'DevContainer Found (Docker Daemon Not Detected)',
      status: 'warning',
      message: '.devcontainer exists but Docker daemon is not responding on host.',
      fixSuggestion: 'Start Docker Desktop / Rancher Desktop or select Host Native runtime.'
    });
  } else {
    results.push({
      id: 'devcontainer_ready',
      title: 'Execution Container Environment',
      status: 'warning',
      message: 'No .devcontainer detected in current workspace.',
      fixSuggestion: 'Add .devcontainer/devcontainer.json to sandbox build and test tools.'
    });
  }

  // 3. Check Host Native C++ Toolchain (GTestDriver, clang-format, TD_ROOT_LIB_DIR)
  const isWindows = process.platform === 'win32';
  const tdRoot = process.env.TD_ROOT_LIB_DIR;

  let gtestFound = false;
  try {
    await execFileAsync(isWindows ? 'where.exe' : 'which', ['GTestDriver']);
    gtestFound = true;
  } catch {
    gtestFound = false;
  }

  let clangFormatFound = false;
  try {
    await execFileAsync(isWindows ? 'where.exe' : 'which', ['clang-format']);
    clangFormatFound = true;
  } catch {
    clangFormatFound = false;
  }

  if (gtestFound && tdRoot) {
    results.push({
      id: 'toolchain_native',
      title: 'Host Native C++ Toolchain',
      status: 'passed',
      message: `GTestDriver found and TD_ROOT_LIB_DIR set (${tdRoot}).`
    });
  } else {
    results.push({
      id: 'toolchain_native',
      title: 'Host Native C++ Toolchain (Windows PATH)',
      status: 'warning',
      message: 'GTestDriver or TD_ROOT_LIB_DIR missing on host PATH.',
      fixSuggestion: 'Use Docker DevContainer runtime to avoid Bob failing compilation/tests.'
    });
  }

  if (clangFormatFound) {
    results.push({
      id: 'clang_format',
      title: 'Code Formatter (clang-format)',
      status: 'passed',
      message: 'clang-format is available.'
    });
  } else {
    results.push({
      id: 'clang_format',
      title: 'Code Formatter (clang-format)',
      status: 'warning',
      message: 'clang-format not found on host PATH.',
      fixSuggestion: 'Install clang-format or rely on DevContainer build image.'
    });
  }

  return results;
}
