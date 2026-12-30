# Assistant (MCP)

Lets an MCP client (Claude Desktop, Claude Code) answer questions about the tree open in Rodoslov and edit it when the
user asks. The app itself still needs no LLM and makes no network calls for this.

    Claude ⇄ stdio ⇄ dist-app/mcp/server.cjs ⇄ assistant.sock (mode 0600, in userData; a named pipe on Windows) ⇄ main process ⇄ OpenDocument

- `src/assistant/tools.ts`: the tools, their schemas and the instructions the client gets. No imports, shared by both ends.
- `src/mcp/server.ts`: the stdio server. Holds no data and never opens a file. Runs on the app's own executable
  (`ELECTRON_RUN_AS_NODE=1`), so the user installs nothing. Starts the app when it is not running.
- `src/app/main/assistant-socket.ts`: one JSON line in, one out.
- `src/assistant/assistant.ts`: runs a tool on the `Model`; edits go through `applyEdits` like the user's own.

Why through the window and not the file: one writer, one lock, one undo history, and the user sees every change at once.

## Rules

- Off by default. Settings → Помощник: off, answers only, answers and edits. The app enforces this, not the client.
- An edit is one journal operation titled «Помощник: …». `undo_last` takes back only such operations.
- Before every edit, undo and save the app asks the user in its own window, with «Нет» as the default, and lists what will
  change (`src/assistant/preview.ts`). The list comes from the edits, not from the model's words. No answer in time, or a
  client that hung up or cancelled, counts as a no.
- Many records at once: `update_people` makes the same change to everybody who meets a condition or is listed,
  `change_many` takes up to 1000 different calls of the adding and updating tools. Either is one question, one journal
  operation and one undo. The question is a window of ours with the whole list and a tick for each record (a system box
  cannot show 390 names); what is unticked is left out and the assistant is told. It waits 3.5 minutes.
  - Conditions on dates are strict here: «после 1930» does not count as "born up to 1940". People whose date is vague or
    missing are named in the answer, not changed.
  - Values set by a human are skipped and named in the window and in the answer; they are changed one by one, with reasons.
  - All or nothing: one wrong item and nothing is done. Two items about one record are refused. No deletions in a batch.
- Edits stay unsaved until the user saves or asks for `save_file`; the first save keeps a `.bak` as always.
- Edits are refused while any form has typed but unsaved text. Other open dialogs are closed by an edit: they hold old data.
- If the assistant has deleted anything since the last save, the question before `save_file` says so. Its edits carry `actor = 'agent'` in the journal.
- Calls go through the same queue as the window's. A call that waits over 45 s behind a question on the screen is
  dropped, and is not carried out later.
- "Only on an explicit request" is in every editing tool's description and in the instructions; that part is up to the
  model. The question in the window and the setting above are the hard limits.
- Whatever the assistant reads goes to the client's servers, living people included. The settings say so.

«Подключить Claude» adds a `rodoslov` entry to `claude_desktop_config.json` and keeps a copy of the previous file in
`claude_desktop_config.json.before-rodoslov`.

«Подключить Gemini» (Mac only) prepares the launch command; the user then adds the server in Gemini's own window once
(Настроить → Коннекторы → + Пользовательское → Локальный MCP-сервер). The app opens that page
(`googlegemini://?target=customize`), gives the name and the command to copy and lists the steps. Gemini 1.156.8 offers other
programs nothing better: an entry in `~/.gemini/config/mcp_config.json` is listed after «@» but never started, and its
`start_mcp_server` tool is not available in chats. Gemini starts local servers in a sandbox that runs nothing from
/Applications but allows `~/.local`, so the app puts a clone of itself (no disk space on APFS) into
`~/.local/share/rodoslov/runtime` with a launcher next to it, and renews both on the first start after an update; the
command stays the same. Either button switches the assistant on when it was off.

For Claude Code, from the installed app:

    claude mcp add rodoslov -e ELECTRON_RUN_AS_NODE=1 \
      -e RODOSLOV_SOCKET="$HOME/Library/Application Support/Родослов/assistant.sock" -- \
      "/Applications/Родослов.app/Contents/MacOS/Родослов" \
      "/Applications/Родослов.app/Contents/Resources/app.asar/dist-app/mcp/server.cjs"
