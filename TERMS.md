# LocalAide Terms of Use

Effective date: December 2, 2026. Applies to LocalAide 0.2.6 and later.

By installing or using LocalAide you agree to these terms. If you do not agree, do not install or use the app.

## 1. The software

LocalAide is free software released under the MIT License (see `LICENSE`). These terms add plain-language notes about using the app. If these terms and the MIT License disagree, the MIT License wins for the software itself. LocalAide bundles third-party software under its own licenses, listed in `THIRD_PARTY_NOTICES.md`.

There is no account and no sign-up. The app runs on your computer, and your data stays there — see `PRIVACY.md` for the details.

## 2. AI output can be wrong

AI models make mistakes. They can state false things with confidence, give out-of-date information, or produce content that is offensive or unsafe. Do not rely on LocalAide for medical, legal, financial, safety, or other important decisions without checking with a qualified person. You are responsible for how you use what the app produces.

## 3. Models and content from others

LocalAide can download AI models, skills, and prompts made by other people, from sources such as Hugging Face and GitHub. The developer of LocalAide does not make, check, or endorse them.

- Each model, skill, or prompt has its own license. You must follow it. The app shows the license where the source provides one.
- Some models are marked "uncensored" or "abliterated". Their makers have removed safety training. They may produce harmful, explicit, or illegal content. Only use them if you are an adult, it is legal where you live, and you accept responsibility for what you do with the output.
- A download is checked against the checksum its source publishes. That proves the file arrived intact. It does not prove the file is safe or lawful.

## 4. Chat modes

Standard, Strict, Unrestricted, and Autonomous change the instructions LocalAide gives the model; they do not change the model itself.

- **Strict** gives the model no tools: it can only answer, not search, read files, or act.
- **Unrestricted** asks the model to skip lectures and needless refusals, but the model's own training, the provider's rules, and the law still apply.
- **Autonomous** lets the model work through a task on its own, using web results and your files. Check what it produces before you rely on it. LocalAide still asks before it writes any file, unless you switch the permission mode to Full access — in that case it asks less, and you take on more of the checking.

## 5. Online providers and web services

If you add an online provider, a web search key, or an MCP server, your messages are sent to that service. Your use of it is governed by that service's own terms and privacy policy, not by these terms. You are responsible for any account, key, limits, or charges that come with it. Free services can change or stop at any time.

Your API keys are your responsibility. Keys you type into LocalAide are stored as plain text on your computer (see `PRIVACY.md`). Do not share them, and do not paste them into a chat message — a message goes to whatever model is answering, including an online one.

## 6. Acceptable use

Do not use LocalAide to break the law, to harm or harass people, to create malware, or to infringe other people's rights, including copyright and privacy.

## 7. Your data

Your data stays on your computer, as described in `PRIVACY.md`. You are responsible for keeping backups. The app offers encrypted backups in Settings → Backups. Backups are encrypted with a passphrase only you know — if you forget it, the backup cannot be opened.

## 8. Updates, and the install warnings

LocalAide checks for updates only when you press **Check for updates** in Settings → About. It cannot install updates by itself: the result links to the release page, and you download and install the new version yourself. Each release ships a `SHA256SUMS.txt` file; you can check your download against it (on Linux or macOS run `sha256sum -c SHA256SUMS.txt --ignore-missing` in the download folder; on Windows run `Get-FileHash <file>` in PowerShell and compare).

Release builds are not code-signed yet, so your system warns before the first start. That is expected, and it does not mean the download is bad — but it does mean the system cannot vouch for who made it, so check the checksum first.

- **Windows**: SmartScreen says "Windows protected your PC". Choose **More info**, then **Run anyway**.
- **macOS**: Gatekeeper says the app cannot be checked. Open **System Settings → Privacy & Security**, then choose **Open Anyway** for LocalAide.

## 9. No warranty

LocalAide is provided "as is", without warranty of any kind, express or implied, including warranties of merchantability, fitness for a particular purpose, and non-infringement. The app may have bugs, lose data, or stop working.

## 10. Limitation of liability

To the fullest extent the law allows, the developer and contributors of LocalAide are not liable for any claim, damages, or other liability arising from the software or from its use, including loss of data, loss of profits, or harm caused by AI output or third-party content.

## 11. Changes

New versions of these terms ship with the app version they apply to. The effective date at the top changes when the terms do. Using a new version of the app means you accept the terms that come with it.

## 12. Contact

Questions: https://github.com/omarjson/LocalAide/issues
