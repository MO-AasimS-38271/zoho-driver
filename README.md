# zoho-claude-driver

MCP server for Zoho Sprints: search and update tickets, and every API endpoint as a tool.

## Tools
| Tool | What it does |
|---|---|
| `find_tickets` | Fuzzy search by words or ticket number; filter by sprint, status, assignee, reporter |
| `list_sprints`, `show_tickets`, `ticket_comments` | Read only |
| `fields` | A ticket's filled and missing mandatory fields, or field names and choices |
| `my_team`, `set_team` | Your saved teammates' unfinished tickets; choose who is in the team |
| `my_day` | Your unfinished tickets, reopened ones, and what is new |
| `ticket_history` | Status changes, reassignments and reopens |
| `ticket_attachments` | List files, or download them to `~/Downloads/zoho/<ticket>/` |
| `start_tickets` | In Progress, assigned to you, required fields filled |
| `ready_tickets` | Bug Testing, assigned to the reporter, required fields filled, test comment |
| `assign_tickets`, `add_comment` | Reassign or comment |

Every writing tool only previews until called with `apply: true`.

## Install (each person)

Needs Node 20 or newer and Claude Code.

    npm install -g git+<repository address>
    zoho-login

The first `zoho-login`:
1. asks for a Zoho client ID and secret: create a **Non-browser Applications** client at
   https://api-console.zoho.in (use your region's address);
2. opens Zoho's approval page: click Accept;
3. lists your workspaces and projects: pick one;
4. adds the server and slash commands to Claude Code. Restart it.

`zoho-login project` switches workspace or project. In Claude Code, `list_projects` and
`set_project` do the same. In a terminal, `my-team` shows your team's open tickets
(`my-team edit` changes the team).

Everything personal stays in `~/.config/`. Never put it inside this folder.

From a copy of the folder: `npm install && npm link` in the top folder, then `zoho-login`.

`sprints_*` tools cover every endpoint in Zoho's API document (`server/catalog.json`,
rebuilt with `scripts/build_catalog.py`). Writes only preview unless `apply` is true, and
`custom_fields` takes the field names shown in Zoho.

## Sprints and the local index
Anywhere a sprint is asked for, give a name ("sprint 05"), an id, `current` or `backlog`.
Searching keeps a ticket list in `~/.cache/zoho-driver/index.json`: open sprints are re-read after
10 minutes, closed ones after a day, or at once with `refresh`.

## Sprints, statuses and fields

If several sprints run at once, setup asks which is your team's. `current` follows it, then the
next one named like it; `ZOHO_SPRINT_ID` overrides.
Statuses and custom fields are found by their names in the chosen project. `start_tickets` and
`ready_tickets` need "In Progress" and "Bug Testing" statuses, and fill these fields where the
project has them: Dev Start Date, Dev End Date, Estimation Days, Dev AI Usage Percent,
Bug Categorisation.

## Signing in and who you are

`zoho-login` (or the `login` tool) opens Zoho's approval page in the browser and also shows a
QR code for a phone camera (OneAuth cannot read it); it needs a "Non-browser Applications"
client saved once with `zoho-login client`. The signed-in user is detected from that
sign-in, so nobody edits code. `ZOHO_USER_ID` overrides it.
