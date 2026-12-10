import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestResult
} from '@playwright/test/reporter';
import fs from 'fs';

interface LayerOutcome {
  title: string;
  status: string;
  durationSec: number;
  reasonMsg: string;
}

class LayerSummaryReporter implements Reporter {
  private outcomes: LayerOutcome[] = [];
  private startTime = 0;

  onBegin(config: FullConfig, suite: Suite) {
    this.startTime = Date.now();
  }

  onTestEnd(test: TestCase, result: TestResult) {
    const rawError = result.error?.message || '';
    const cleanError = rawError.replace(/\u001b\[[0-9;]*m/g, '').split('\n')[0] || '';
    const skipAnnotation = result.annotations.find(a => a.type === 'skip')?.description || '';
    const reasonMsg = result.status === 'skipped'
      ? (skipAnnotation || cleanError || 'Skipped')
      : cleanError;

    this.outcomes.push({
      title: test.title,
      status: result.status,
      durationSec: Math.round(result.duration / 1000),
      reasonMsg
    });
  }

  private formatDuration(totalMs: number): string {
    const totalSeconds = Math.round(totalMs / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    if (hours > 0) {
      return `${hours}h ${minutes}m ${seconds}s`;
    }
    if (minutes > 0) {
      return `${minutes}m ${seconds}s`;
    }
    return `${seconds}s`;
  }

  onEnd(result: FullResult) {
    const elapsedMs = Date.now() - this.startTime;
    const formattedElapsed = this.formatDuration(elapsedMs);

    const passed = this.outcomes.filter(o => o.status === 'passed');
    const failed = this.outcomes.filter(o => o.status !== 'passed' && o.status !== 'skipped');
    const skipped = this.outcomes.filter(o => o.status === 'skipped');

    console.log('\n====================================================================');
    console.log(`  AUSCOPE LAYER SUITE SUMMARY (${result.status.toUpperCase()})`);
    console.log(`  Passed: ${passed.length} | Failed: ${failed.length} | Skipped: ${skipped.length} | Total: ${this.outcomes.length}`);
    console.log(`  Total Elapsed Time: ${formattedElapsed}`);
    console.log('====================================================================');

    const lines: string[] = [
      `# AuScope Layer UI Test Summary`,
      `- **Overall Status:** ${result.status.toUpperCase()}`,
      `- **Total Elapsed Time:** ${formattedElapsed}`,
      `- **Passed:** ${passed.length} | **Failed:** ${failed.length} | **Skipped:** ${skipped.length} | **Total:** ${this.outcomes.length}`,
      ``
    ];

    if (failed.length > 0) {
      console.log('\nFAILED LAYERS:');
      lines.push(`## Failed Layers (${failed.length})`, ``, `| Layer Test | Duration | Failure Reason |`, `| :--- | :--- | :--- |`);

      for (const f of failed) {
        console.log(`  ❌ ${f.title} (${f.durationSec}s)`);
        console.log(`     -> ${f.reasonMsg}`);
        lines.push(`| ${f.title} | ${f.durationSec}s | ${String(f.reasonMsg).replace(/\|/g, '\\|')} |`);
      }
      lines.push(``);
      console.log('\nCheck ./test-failures/ for full-page and crosshair diff screenshots.');
    }

    if (skipped.length > 0) {
      console.log('\nSKIPPED LAYERS:');
      lines.push(`## Skipped Layers (${skipped.length})`, ``, `| Layer Test | Duration | Skip Reason |`, `| :--- | :--- | :--- |`);

      for (const s of skipped) {
        console.log(`  ⏭️ ${s.title} (${s.durationSec}s)`);
        console.log(`     -> ${s.reasonMsg}`);
        lines.push(`| ${s.title} | ${s.durationSec}s | ${String(s.reasonMsg).replace(/\|/g, '\\|')} |`);
      }
      lines.push(``);
    }

    if (failed.length === 0 && skipped.length === 0) {
      console.log('\nAll executed layers passed!');
      lines.push(`All executed layers passed!`);
    }

    console.log('====================================================================\n');
    fs.writeFileSync('layer-test-summary.md', lines.join('\n'), 'utf-8');
  }
}

export default LayerSummaryReporter;
