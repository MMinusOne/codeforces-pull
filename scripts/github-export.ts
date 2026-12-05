import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';

function run(command: string, args: string[], inherit = true): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: inherit ? 'inherit' : 'ignore' });
    child.on('error', reject);
    child.on('exit', code => resolve(code ?? 1));
  });
}
async function git(args: string[]) {
  if (await run('git', args)) throw new Error(`Git command failed: ${args[0]}`);
}
async function checkpoint() {
  await git(['add', '--', 'problems']);
  if (await run('git', ['diff', '--cached', '--quiet', '--', 'problems'], false) === 0) return;
  await git(['commit', '-m', 'Save Codeforces problem checkpoint', '--only', '--', 'problems']);
  // Preserve changes pushed by the user while this export was running.
  await git(['pull', '--rebase', 'origin', branch]);
  await git(['push', 'origin', `HEAD:${branch}`]);
}

const branch = process.env.EXPORT_BRANCH ?? 'main';
if (!branch) throw new Error('EXPORT_BRANCH is required.');
const rawLimit = process.env.EXPORT_LIMIT ?? '3000';
const limit = Number(rawLimit);
if (!/^\d+$/.test(rawLimit) || !Number.isSafeInteger(limit) || limit < 1) throw new Error('EXPORT_LIMIT must be a positive integer.');
if (process.env.GITHUB_ACTIONS === 'true') {
  await git(['config', 'user.name', 'github-actions[bot]']);
  await git(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com']);
}
const deadline = Date.now() + 4.5 * 60 * 60 * 1000;
let attempted = 0;
let first = true;
while (attempted < limit && Date.now() < deadline) {
  const args = ['src/main.ts', '--concurrency', '6', '--limit', String(Math.min(100, limit - attempted))];
  if (process.env.EXPORT_GYM === 'false') args.push('--problemset-only');
  if (first && process.env.EXPORT_REFRESH === 'true') args.push('--refresh');
  first = false;
  const code = await run(process.execPath, args);
  await checkpoint();
  if (code !== 0) { process.exitCode = code; break; }
  const summary = JSON.parse(await readFile('problems.state/last-run.json', 'utf8'));
  attempted += summary.attempted;
  console.log(`This run has attempted ${attempted}/${limit} missing statements.`);
  if (!summary.limited || summary.attempted === 0) break;
}
console.log('Committed problem JSON files are available in the repository problems folder.');
