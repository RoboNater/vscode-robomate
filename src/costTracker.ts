import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs/promises';
import { RobomateHubClient } from './hubClient';

export interface TokenSummaryTotals {
  call_count: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_reasoning_tokens: number;
  total_cache_read_tokens: number;
  total_cache_write_tokens: number;
  total_credits: number;
}

export interface ActorTokenSummary {
  actor: string;
  call_count: number;
  input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  credits: number;
}

export interface TokenSummaryResponse {
  totals?: TokenSummaryTotals;
  by_actor?: Record<string, ActorTokenSummary>;
  by_task?: Record<string, Record<string, unknown>>;
}

export class CostTrackerService {
  constructor() {}

  public getDailyLimit(): number {
    return vscode.workspace.getConfiguration('robomate.tracking').get<number>('dailyCreditLimit', 250);
  }

  public getWeeklyLimit(): number {
    return vscode.workspace.getConfiguration('robomate.tracking').get<number>('weeklyCreditLimit', 1200);
  }

  public async fetchSummary(client: RobomateHubClient, runId?: string): Promise<TokenSummaryResponse> {
    try {
      const params: Record<string, unknown> = {};
      if (runId) {
        params.run_id = runId;
      }
      return await client.rpc<TokenSummaryResponse>('hub.token_summary', params);
    } catch {
      return { totals: undefined, by_actor: {}, by_task: {} };
    }
  }

  public formatStatusBarText(summary: TokenSummaryResponse): string {
    const dailyLimit = this.getDailyLimit();
    const currentCredits = summary.totals?.total_credits || 0.0;
    const pct = Math.round((currentCredits / dailyLimit) * 100);

    const cacheSavings = summary.totals?.total_cache_read_tokens || 0;
    const cacheIndicator = cacheSavings > 0 ? ' ⚡' : '';

    return `$(dashboard) ${currentCredits.toFixed(1)}/${dailyLimit} Credits (${pct}%)${cacheIndicator}`;
  }

  public async exportMetricsCsv(client: RobomateHubClient, defaultName = 'robomate-metrics.csv'): Promise<void> {
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || 'C:\\workspace';
    const uri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(ws, defaultName)),
      filters: { 'CSV Files': ['csv'] }
    });

    if (!uri) {
      return;
    }

    try {
      // Fetch summary and write formatted CSV
      const summary = await this.fetchSummary(client);
      const totals = summary.totals || {
        call_count: 0,
        total_input_tokens: 0,
        total_output_tokens: 0,
        total_reasoning_tokens: 0,
        total_cache_read_tokens: 0,
        total_cache_write_tokens: 0,
        total_credits: 0.0
      };

      const rows: string[] = [
        'category,actor,input_tokens,output_tokens,reasoning_tokens,cache_read_tokens,cache_write_tokens,credits',
        `total,all,${totals.total_input_tokens},${totals.total_output_tokens},${totals.total_reasoning_tokens},${totals.total_cache_read_tokens},${totals.total_cache_write_tokens},${totals.total_credits.toFixed(4)}`
      ];

      for (const [actor, data] of Object.entries(summary.by_actor || {})) {
        rows.push(
          `actor,${actor},${data.input_tokens},${data.output_tokens},${data.reasoning_tokens},${data.cache_read_tokens},${data.cache_write_tokens},${data.credits.toFixed(4)}`
        );
      }

      await fs.writeFile(uri.fsPath, rows.join('\n') + '\n', 'utf8');
      vscode.window.showInformationMessage(`Successfully exported metrics to ${path.basename(uri.fsPath)}`);
    } catch (err: any) {
      vscode.window.showErrorMessage(`Failed to export metrics: ${err.message}`);
    }
  }
}
