#!/usr/bin/env node
/**
 * my-team        your team's unfinished tickets (choose the team first, if none)
 * my-team edit   change who is in the team
 */
import { choose } from './picker.js';
import { myTeam, savedTeam, setTeam } from './team.js';
import { Zoho } from './zoho.js';

try {
  const zoho = new Zoho();
  const team = savedTeam();
  if (!team.length || process.argv[2] === 'edit') {
    if (!process.stdin.isTTY) throw new Error('choosing needs a real terminal: run `my-team edit` there, not through Claude Code');
    console.log('Loading users...');
    const people = (await zoho.people()).sort((a, b) => a.name.localeCompare(b.name));
    const ids = await choose(people, team.map(m => m.id));
    if (!ids?.length) {
      console.log('Nothing changed.');
      process.exit(0);
    }
    console.log(`Saved: ${(await setTeam(zoho, ids, 'replace')).team.join(', ')}\n`);
  }
  console.log('Loading tickets...');
  for (const member of (await myTeam(zoho)).members ?? []) {
    console.log(`\n\x1b[1m${member.name}\x1b[0m — ${member.open} open`);
    for (const [status, titles] of Object.entries(member.byStatus)) {
      console.log(`  ${status} (${titles.length})`);
      for (const title of titles) console.log(`    ${title}`);
    }
  }
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
