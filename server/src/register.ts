/** After signing in: add the server and its slash commands to Claude Code, if missing. */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function register(run = execFileSync, home = homedir()): string {
  const commands = fileURLToPath(new URL('../../commands', import.meta.url));
  const target = join(home, '.claude', 'commands');
  if (existsSync(commands)) {
    mkdirSync(target, { recursive: true });
    for (const file of readdirSync(commands)) if (!existsSync(join(target, file))) copyFileSync(join(commands, file), join(target, file));
  }
  const server = fileURLToPath(new URL('./server.js', import.meta.url));
  try {
    run('claude', ['mcp', 'get', 'zoho-driver'], { stdio: 'ignore' });
    return 'Claude Code already has zoho-driver.';
  } catch { /* not there yet */ }
  try {
    run('claude', ['mcp', 'add', '-s', 'user', 'zoho-driver', '--', 'node', server], { stdio: 'ignore' });
    return 'Added zoho-driver to Claude Code. Restart it to use the tools.';
  } catch {
    return `Could not add it to Claude Code. Run: claude mcp add -s user zoho-driver -- node ${server}`;
  }
}
