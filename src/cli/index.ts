#!/usr/bin/env node
import { diagnosticReport, TimonelError } from '../contracts/diagnostics.js';
import { boardHelp, runBoard } from './commands/board.js';
import { embarkHelp, runEmbark } from './commands/embark.js';
import { rigHelp, runRig } from './commands/rig.js';
import { inspectHelp, runInspect } from './commands/inspect.js';

const help =
  'Usage: tl <command> [options]\n\nCommands:\n  embark  Initialize a typed Voyage project\n  board  Import a chart and generate typed values and a content lock\n  rig  Compile and register a local Helm artifact\n  inspect  Validate a pinned Helm artifact and rendered policies\n\nRun tl <command> --help for options.';

/** CLI boundary: emit safe versioned reports and set an exit code without forced exit. */
async function main(args: readonly string[]): Promise<void> {
  const json = args.includes('--json');
  try {
    if (args.length === 0 || (args.length === 1 && args[0] === '--help')) {
      process.stdout.write(help + '\n');
      return;
    }
    if (args[0] === 'embark') {
      if (args.length === 2 && args[1] === '--help') {
        process.stdout.write(embarkHelp + '\n');
        return;
      }
      const result = await runEmbark(args.slice(1));
      process.exitCode = result.report.exitCode;
      process.stdout.write(
        json
          ? JSON.stringify(result) + '\n'
          : 'Embark: ' + result.report.outcome + '\n' + result.files.join('\n') + '\n',
      );
      return;
    }
    if (args[0] === 'rig') {
      if (args.length === 2 && args[1] === '--help') {
        process.stdout.write(rigHelp + '\n');
        return;
      }
      const result = await runRig(args.slice(1));
      process.exitCode = result.report.exitCode;
      process.stdout.write(
        json
          ? JSON.stringify(result) + '\n'
          : 'Rig: ' +
              result.report.outcome +
              '\nArtifact: ' +
              result.digest +
              '\nChart: ' +
              result.chartPath +
              '\n',
      );
      return;
    }
    if (args[0] === 'inspect') {
      if (args.length === 2 && args[1] === '--help') {
        process.stdout.write(inspectHelp + '\n');
        return;
      }
      const result = await runInspect(args.slice(1));
      process.exitCode = result.report.exitCode;
      process.stdout.write(
        json
          ? JSON.stringify(result) + '\n'
          : 'Inspect: ' +
              result.report.outcome +
              '\n' +
              result.report.diagnostics.map((item) => item.message).join('\n') +
              (result.report.diagnostics.length ? '\n' : ''),
      );
      return;
    }
    if (args[0] !== 'board') throw new TimonelError('INVALID_INPUT');
    if (args.length === 2 && args[1] === '--help') {
      process.stdout.write(boardHelp + '\n');
      return;
    }
    const result = await runBoard(args.slice(1), process.env);
    process.exitCode = result.report.exitCode;
    process.stdout.write(
      json
        ? JSON.stringify(result) + '\n'
        : 'Board: ' +
            result.report.outcome +
            '\n' +
            (result.lockDigest === undefined ? '' : 'Lock: ' + result.lockDigest + '\n') +
            result.report.diagnostics.map((item) => item.message).join('\n') +
            (result.report.diagnostics.length ? '\n' : ''),
    );
  } catch (error) {
    const code =
      error instanceof TimonelError
        ? error.diagnostic.code
        : typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            typeof error.code === 'string' &&
            error.code.startsWith('ERR_PARSE_ARGS_')
          ? 'INVALID_INPUT'
          : 'OPERATION_FAILED';
    const report = diagnosticReport([code]);
    process.exitCode = report.exitCode;
    const text = json
      ? JSON.stringify({ report })
      : report.diagnostics.map((item) => item.message).join('\n');
    process.stdout.write(text + '\n');
  }
}
await main(process.argv.slice(2));
