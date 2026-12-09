import * as fs from 'fs/promises';
import * as path from 'path';
import * as vscode from 'vscode';

export interface HubEndpoint {
  name: string;
  url: string;
  port?: number;
  pid?: number;
  checkout?: string;
  repo_root?: string;
  state_dir?: string;
  token_file?: string;
  hub_id?: string;
}

export interface AgentRecord {
  name: string;
  role: string;
  life_state: 'alive' | 'stalled' | 'failed' | 'lost' | 'idle' | string;
  task?: string;
  last_seen?: string;
  wait_profile?: {
    tool?: string;
    elapsed_s?: number;
    holding?: boolean;
    waiting?: boolean;
  };
}

export interface HubStatusResult {
  name?: string;
  url: string;
  hub_id?: string;
  checkout?: string;
  repo_root?: string;
  origin?: string;
  forge?: string;
  default_branch?: string;
  run_id?: string;
  state_dir?: string;
  token_file?: string;
  workflow?: {
    id?: string;
    run_id?: string;
    status: 'active' | 'escalated' | 'completed' | 'abandoned' | string;
    headline: string;
    statement_sha256?: string;
  } | null;
  agents: AgentRecord[];
  orchestrator?: {
    name: string;
    session?: string;
    last_seen?: string;
    wait_profile?: Record<string, unknown>;
  } | null;
  operator_questions?: number;
  gate?: Record<string, unknown> | null;
  pr?: {
    branch?: string;
    url?: string;
    status?: string;
  } | null;
  delivery?: string;
  findings?: number;
  closeout?: {
    state: string;
    submitted_count: number;
    expected_count: number;
  } | null;
}

export interface OperatorQuestion {
  question_id: number;
  asked?: string;
  actor?: string;
  question: string;
  options: string[];
}

export interface TimelineRecord {
  id: number;
  ts: string;
  kind: string;
  actor?: string;
  label: string;
  untrusted?: {
    note?: string;
    task_title?: string;
  };
}

export class RobomateHubClient implements vscode.Disposable {
  private abortController = new AbortController();
  private lastCursor: string | undefined = undefined;
  private cachedBearerToken: string | null = null;
  private cachedOperatorToken: string | null = null;

  constructor(public readonly endpoint: HubEndpoint) {}

  public async getBearerToken(): Promise<string> {
    if (this.cachedBearerToken) {
      return this.cachedBearerToken;
    }

    if (this.endpoint.token_file) {
      try {
        const raw = await fs.readFile(this.endpoint.token_file, 'utf8');
        this.cachedBearerToken = raw.trim();
        return this.cachedBearerToken;
      } catch (err) {
        // Fall through
      }
    }

    // Try locating token in state_dir / token / token
    if (this.endpoint.state_dir) {
      const parentDir = path.dirname(this.endpoint.state_dir);
      const candidates = [
        path.join(parentDir, 'token', 'token'),
        path.join(this.endpoint.state_dir, 'token'),
        path.join(this.endpoint.state_dir, 'token', 'token')
      ];
      for (const candidate of candidates) {
        try {
          const raw = await fs.readFile(candidate, 'utf8');
          this.cachedBearerToken = raw.trim();
          return this.cachedBearerToken;
        } catch {
          // Continue searching
        }
      }
    }

    return '';
  }

  public async getOperatorToken(): Promise<string> {
    if (this.cachedOperatorToken) {
      return this.cachedOperatorToken;
    }

    const isWindows = process.platform === 'win32';
    const localAppData = isWindows
      ? (process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || process.env.HOME || '', 'AppData', 'Local'))
      : (process.env.XDG_STATE_HOME || path.join(process.env.HOME || '', '.local', 'state'));

    const candidatePaths = [
      path.join(localAppData, 'robomate', 'operator-token'),
      path.join(localAppData, 'robomate', 'operator_token')
    ];

    for (const p of candidatePaths) {
      try {
        const raw = await fs.readFile(p, 'utf8');
        if (raw.trim().length > 0) {
          this.cachedOperatorToken = raw.trim();
          return this.cachedOperatorToken;
        }
      } catch {
        // Continue searching
      }
    }

    return '';
  }

  public async rpc<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const bearerToken = await this.getBearerToken();
    const operatorToken = await this.getOperatorToken();

    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };
    if (bearerToken) {
      headers['Authorization'] = `Bearer ${bearerToken}`;
    }
    if (operatorToken) {
      headers['X-Robomate-Operator'] = operatorToken;
    }

    const payload = {
      jsonrpc: '2.0',
      id: Date.now(),
      method,
      params
    };

    const response = await fetch(`${this.endpoint.url}/rpc`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: this.abortController.signal
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Hub RPC HTTP ${response.status} (${response.statusText}): ${errorText}`);
    }

    const body = (await response.json()) as { result?: T; error?: { code: number; message: string; data?: unknown } };
    if (body.error) {
      throw new Error(`Hub RPC Error [${body.error.code}] (${method}): ${body.error.message}`);
    }

    return body.result as T;
  }

  public async getStatus(): Promise<HubStatusResult> {
    return this.rpc<HubStatusResult>('hub.status', {});
  }

  public async getOpenQuestions(): Promise<{ questions: OperatorQuestion[] }> {
    return this.rpc<{ questions: OperatorQuestion[] }>('hub.questions', {});
  }

  public async answerQuestion(questionId: number, option?: number, text?: string): Promise<unknown> {
    let answerText = text?.trim() || '';

    if (option !== undefined && option > 0) {
      try {
        const qRes = await this.getOpenQuestions();
        const question = (qRes.questions || []).find((q) => q.question_id === questionId);
        if (question && question.options && question.options.length >= option) {
          const optionStr = question.options[option - 1];
          answerText = text && text.trim().length > 0 ? `${optionStr} (Note: ${text.trim()})` : optionStr;
        }
      } catch {
        // Fall back to text if question lookup fails
      }
    }

    if (!answerText) {
      answerText = option ? `Option ${option}` : 'Approved';
    }

    // Robomate hub.answer expects strictly {"question_id": int, "answer": string}
    return this.rpc('hub.answer', {
      question_id: Math.trunc(questionId),
      answer: answerText
    });
  }

  public async getRunReport(runId?: string): Promise<{ markdown: string }> {
    const params: Record<string, unknown> = {};
    if (runId) {
      params.run_id = runId;
    }
    return this.rpc<{ markdown: string }>('hub.report', params);
  }

  public async abandonRun(runId: string, reason?: string): Promise<unknown> {
    return this.rpc('hub.abandon', {
      run_id: runId,
      ...(reason ? { reason } : {})
    });
  }

  public async submitWork(params: {
    statement?: string;
    file?: string;
    issue?: number;
    policy?: Record<string, unknown>;
  }): Promise<unknown> {
    return this.rpc('hub.submit', params);
  }

  public async startTimelineStream(
    onEvents: (records: TimelineRecord[]) => void,
    onEscalation: (question: OperatorQuestion) => void
  ): Promise<void> {
    while (!this.abortController.signal.aborted) {
      try {
        const params: Record<string, unknown> = {
          wait_s: 20,
          tail: this.lastCursor === undefined ? 50 : undefined,
          cursor: this.lastCursor,
          notes: true
        };

        const res = await this.rpc<{
          events?: TimelineRecord[];
          records?: TimelineRecord[];
          cursor?: string;
        }>('hub.timeline', params);

        const records = res.events || res.records || [];
        if (res.cursor) {
          this.lastCursor = res.cursor;
        }

        if (records.length > 0) {
          onEvents(records);

          // Check if questions are open
          const questionsRes = await this.getOpenQuestions().catch(() => ({ questions: [] }));
          if (questionsRes.questions && questionsRes.questions.length > 0) {
            for (const q of questionsRes.questions) {
              onEscalation(q);
            }
          }
        }
      } catch (err: unknown) {
        if (this.abortController.signal.aborted) {
          return;
        }
        // Hub might be temporarily restarting or busy; backoff safely
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    }
  }

  public dispose(): void {
    this.abortController.abort();
  }
}

/**
 * Discovers active local hubs from %LOCALAPPDATA%\robomate\hubs.json (or XDG_STATE_HOME on Linux/macOS)
 */
export async function discoverLocalHubs(): Promise<HubEndpoint[]> {
  const isWindows = process.platform === 'win32';
  const baseDir = isWindows
    ? (process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || process.env.HOME || '', 'AppData', 'Local'))
    : (process.env.XDG_STATE_HOME || path.join(process.env.HOME || '', '.local', 'state'));

  const hubsFile = path.join(baseDir, 'robomate', 'hubs.json');
  const discovered: HubEndpoint[] = [];

  try {
    const content = await fs.readFile(hubsFile, 'utf8');
    const parsed = JSON.parse(content);
    const list: any[] = Array.isArray(parsed) ? parsed : Array.isArray(parsed.hubs) ? parsed.hubs : [];
    for (const item of list) {
      if (item && item.url) {
        discovered.push({
          name: item.name || 'unnamed',
          url: item.url,
          port: item.port,
          pid: item.pid,
          checkout: item.checkout || item.repo_root,
          repo_root: item.repo_root,
          state_dir: item.state_dir,
          token_file: item.token_file,
          hub_id: item.hub_id
        });
      }
    }
  } catch {
    // hubs.json might not exist if no hub has run yet
  }

  // Also probe fallback localhost:8420 if no entry was recorded
  if (discovered.length === 0) {
    try {
      const probeRes = await fetch('http://127.0.0.1:8420/healthz', { signal: AbortSignal.timeout(1000) });
      if (probeRes.ok) {
        discovered.push({
          name: 'local',
          url: 'http://127.0.0.1:8420',
          port: 8420
        });
      }
    } catch {
      // Not running
    }
  }

  return discovered;
}
