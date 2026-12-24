#!/usr/bin/env node
/**
 * node dist/login.js           approve in the browser (a QR code is shown too)
 * node dist/login.js client    save the client id and secret (asked here, not passed as arguments)
 * node dist/login.js <code>    sign in with a Self Client grant code
 * node dist/login.js project   choose the workspace and project again
 */
import { rmSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import QRCode from 'qrcode';
import { SCOPES, finish, hasClient, openInBrowser, save, savedSignIn, start } from './auth.js';
import { TOKEN_URL } from './config.js';
import { register } from './register.js';
import { needsProject, setUpProject } from './setup.js';
import { TOKEN_FILE } from './zoho.js';

const arg = process.argv[2];
/** Asks for the Zoho client's id and secret, so they are never part of this project. */
async function askClient() {
    const ask = createInterface({ input: process.stdin, output: process.stdout });
    const client_id = (await ask.question('Client ID: ')).trim();
    const client_secret = (await ask.question('Client Secret: ')).trim();
    ask.close();
    if (!client_id || !client_secret) throw new Error('both are needed');
    save({ ...savedSignIn(), device: { client_id, client_secret } });
}

try {
  if (arg === 'client') {
    await askClient();
    console.log('Saved. Now run: zoho-login');
  } else if (arg === 'project') {
    console.log(await setUpProject());
  } else if (arg) {
    const saved = savedSignIn();
    const query = new URLSearchParams({ grant_type: 'authorization_code', client_id: saved.client_id, client_secret: saved.client_secret, code: arg });
    const reply: any = await (await fetch(`${TOKEN_URL}?${query}`, { method: 'POST' })).json();
    if (!reply.refresh_token) throw new Error(`Zoho did not return a sign-in: ${reply.error ?? 'unknown error'}\nPermissions to ask for:\n${SCOPES}`);
    const { user: _previous, ...rest } = saved;
    save({ ...rest, refresh_token: reply.refresh_token });
    rmSync(TOKEN_FILE, { force: true });
    console.log('Signed in again.');
  } else {
    if (!hasClient() && process.stdin.isTTY) {
      console.log('First time: paste the Zoho client ID and secret (a "Non-browser Applications" client).');
      await askClient();
    }
    const pending = await start();
    console.log(await QRCode.toString(pending.url, { type: 'terminal', small: true }));
    openInBrowser(pending.url);
    console.log(`The approval page is opening in your browser: click Accept.\nOr scan the code with a phone camera (not OneAuth), or open:\n${pending.url}\n\nWaiting...`);
    await finish(pending);
    console.log('Signed in.');
    if (needsProject() && process.stdin.isTTY) console.log(await setUpProject());
    console.log(register());
  }
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
