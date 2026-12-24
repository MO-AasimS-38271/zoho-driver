---
description: Sign in to Zoho
---
Call the zoho-driver `login` tool. The approval page opens in the browser, so reply with one line: click Accept, then ask me to check.
If the tool says there is no usable client, tell the user to run `zoho-login` in their own terminal.
Once signed in, call `list_projects`; if `using` is null, ask the user which workspace and project, then call `set_project`.
