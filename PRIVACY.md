# LocalAide Privacy Policy

Effective date: December 2, 2026. Applies to LocalAide 0.2.6 and later.

LocalAide is a desktop app that runs AI models on your own computer. This policy explains what the app does with your information, written from what the app's code actually does.

## The short version

- LocalAide has no account, no sign-up, no analytics, no crash reporting, and no advertising.
- Your chats, notes, documents, and settings are stored on your computer and nowhere else.
- The app connects to the internet only when you ask it to, for the actions listed below.
- The developer of LocalAide does not receive, see, or store anything you do in the app.
- There is one exception to "nothing leaves your computer": if you add an online AI provider and pick one of its models, your messages go to that provider. That is your choice, and the chat header shows a cloud badge while it is on.

## What is stored on your computer

Everything lives in a folder named `.aiassistant` in your home folder:

| What | Where |
|---|---|
| Chats | `~/.aiassistant/conversations/` |
| Memory notes | `~/.aiassistant/memory/` |
| Your document library (text taken from files you add, and its search index) | `~/.aiassistant/index/library.db` |
| Saved skills (prompts) | `~/.aiassistant/skills/` |
| Downloaded models | `~/.aiassistant/models/` |
| Settings | `~/.aiassistant/config.json` |
| Logs of what the app did, and of file actions the assistant took | `~/.aiassistant/logs/` and the library database |

These files stay on your computer when you update or uninstall the app. You can delete them at any time by deleting the folder. Settings → Privacy & files also has controls to clear memory and the activity log.

## Your API keys

Read this part carefully — it is the one place where LocalAide is less safe than it looks.

- **Keys you type into LocalAide** (an online provider's API key, a web search key) are stored as **plain text in `~/.aiassistant/config.json`**. They are protected only by your computer's user account — anyone who can read your files can read them. The app masks them on screen (showing only a few characters), but on disk they are not encrypted.
- **Some providers sign in through their own app or command-line tool** instead of a pasted key. In that case LocalAide never sees the credential; it stays with that provider's own login.
- A key is sent only to the provider it belongs to, and only when you use that provider. It is never sent to the developer of LocalAide.
- Backups leave keys out unless you choose to include them (see below).

## When LocalAide uses the internet

Nothing is contacted when the app starts, and nothing is sent in the background. The app connects only when you take one of these actions:

| Your action | Who is contacted | What is sent |
|---|---|---|
| Load the first local model (once) | GitHub (`github.com`, `objects.githubusercontent.com`) | A download of the llama.cpp model engine built for your processor; nothing about you or your data |
| Download a model, refresh the model catalog, or browse models on Hugging Face | Hugging Face (`huggingface.co`) and GitHub (`raw.githubusercontent.com`) | The model or search words you chose |
| Search the web or read a web page | The search provider you picked (DuckDuckGo, Wikipedia, Exa, or Firecrawl; "Automatic" tries any provider you added a key for, then DuckDuckGo, Exa and Wikipedia — all work without a key). To read a page, the reader you picked, or in turn your Firecrawl setup, Jina Reader, Exa, and finally the page's own website (Direct) | Your search words or the page address, plus your key for that provider if you added one. With Direct, the website itself sees the request, like opening it in a browser; addresses inside your computer or local network are never read |
| Send a chat message with web search on, or in a mode that gathers from the web | The same search provider and page readers, only when the model, or a subagent it starts, decides to search or read a page. With web search off, subagents cannot use the web either | The search words the model chose and the addresses of pages it reads. The tool cards and the subagent steps under the answer show each one |
| Turn on an online provider and chat with one of its models | The provider you added | Your messages, the chat history the model needs, and your key for that provider. A message goes online only when you pick an online model — local models never send anything out |
| Press **Load models** or **Refresh** for an online provider | That provider | A request for its model list, with your key for it |
| Switch on an MCP server that is a web address, and chat | That server, only when the model calls one of its tools | The tool input the model wrote (shown in the tool card), plus any header, such as a token, you saved for it |
| Add an MCP server that is a program on your computer | Whatever that program connects to. LocalAide starts it with your permissions and sends it the tool input the model writes | Depends on the program. Add only programs you trust |
| Browse or import skills | GitHub (`api.github.com`, `raw.githubusercontent.com`) | The name of the collection you opened, and which skills' descriptions to show |
| Check for updates | GitHub (`github.com`, `api.github.com`) | A request for the newest release; nothing about you or your data. The result links to the release page — the app cannot install updates by itself |

Like any website, each service sees your computer's IP address when the app connects. Each of these services has its own privacy policy, and the developer of LocalAide has no control over them. Read their policies before you send them anything sensitive. Requests go straight from your computer to that service. They do not pass through any server run by the developer of LocalAide.

While chat uses a model on your computer (the default), your messages are processed only by that model. Files you attach are read on your computer, and their text goes to the model that answers.

Tools that change something (writing a workspace file, saving a note, most MCP tools) ask you first. Every tool the model uses is recorded in the activity log.

## Backups

Settings → Backups makes one `.labak` archive of your config, memory notes, and conversations. It is encrypted with AES-256-GCM; the key comes from your passphrase using scrypt. Your passphrase is never stored anywhere — if you forget it, the backup cannot be opened, by you or by anyone else.

API keys are left out of backups unless you choose to include them. The archive is a plain portable file: you can store it wherever you like (a cloud sync folder gives you off-machine redundancy with no cloud login in the app).

## Children

LocalAide is not directed at children under 13 and collects no information from anyone.

## Changes to this policy

A new version of this policy ships with the app version it applies to and is listed in `CHANGELOG.md`. The effective date at the top changes when the policy does. Using a new version of the app means you accept the policy that comes with it.

## Contact

Questions about this policy: open an issue at https://github.com/omarjson/LocalAide/issues. To report a security problem privately, use https://github.com/omarjson/LocalAide/security/advisories/new.
