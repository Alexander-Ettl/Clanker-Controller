# EU and GDPR compliance

Technical guidance for building in the EU and Germany with Clanker Controller. It is not legal advice. You are responsible for
what you publish; a lawyer or your data protection officer has the last word. Settings > **Loops** holds the two switches described here.

## What leaves your computer

When you run a task, the selected CLI sends the provider your prompt, supplied attachments and any file content the agent
reads and includes in its requests. Providers are Anthropic (Claude Code), OpenAI (Codex), Google (Antigravity), GitHub
(Copilot) and xAI (Grok). A provider switch can send quoted text, prior answers and a handoff summary to the next provider.
Each provider's account settings and service terms govern its retention and use of that content.

Other flows depend on your settings and the services you connect:

| Feature | What can leave your device |
| --- | --- |
| Auto routing | Cloudflare Workers AI or Groq can receive portions of your request and recent context, project identifiers and, for supported routing calls, a screenshot. Configured private-project exclusions and redaction limit what routing sends. |
| Work-context icons | When enabled and connected, Cloudflare Workers AI can receive excerpts of the current and earlier prompts to classify the chat. |
| Chat naming | Selecting Groq in Chat names sends the first prompt to Groq when a key is available. The default uses the agent’s title or a locally derived label. |
| Voice | Cloud transcription sends microphone audio to Groq. Local transcription runs on your device. Optional cleanup can send text to a connected Groq or Cloudflare account. |
| Loops | Scouts and reviewers send selected excerpts, diffs or images to their providers. Editors can read and use the contents of the working copy. Pattern redaction covers only the paths and patterns described below. |
| Telegram | Telegram processes enabled alerts, remote prompts and replies. A Cloudflare tunnel, when enabled, carries remote interface traffic. |
| Feedback | Submitting a report sends the selected text and diagnostics to a public GitHub issue. Attachments added on GitHub are public with the issue. Review the report and its attachments before posting. |
| Google Cloud warm-up | No longer offered. Earlier versions could store a separate Codex login and a schedule in the user-selected Google Cloud project. Where that still exists, Chat Settings > Usage & Limits shows it and removes it with the stored login. |

Clanker stores its own chat history, attachments, logs and other working data locally. Copies may also exist in the CLI's
own history, with the selected services or in backups. Removing a local chat does not delete copies held by another service.

Before enabling a flow for customer, patient or employee data, identify who controls that processing, confirm which provider
plan is in use, and verify any processing agreement and international transfer safeguards the workflow requires. A provider's
business or API label alone does not establish those safeguards.
[Anthropic](https://www.anthropic.com/legal/data-processing-addendum),
[OpenAI](https://openai.com/policies/data-processing-addendum/),
[Google Cloud](https://cloud.google.com/terms/data-processing-addendum),
[Cloudflare](https://www.cloudflare.com/cloudflare-customer-dpa/),
[Groq](https://console.groq.com/docs/your-data), [Telegram](https://telegram.org/privacy).

## Loops

Two switches, both on by default (`aiChatPanel.complianceScout`, `aiChatPanel.complianceRedact`).

**Hide personal data from cloud models.** Scouts, verifiers, judges and the recent-changes diff are cloud calls. Before they are
built, real-looking e-mail addresses, IBANs (checksum-validated, so ordinary ids are not mistaken) and phone numbers are replaced
by `[email]`, `[iban]` and `[phone]` inside their line, so cited line numbers stay valid. Examples (`example.com`, `localhost`,
`img@2x.png`, the documentation IBAN) are left alone. Your files and the private copy the editors work in keep the real values;
`lib/loop-compliance.js` `redactPersonalData`. Editors are the agents you chose and see the private copy.

**EU compliance check.** One more scout (`compliance`, the eleventh) reads the project for indicators of GDPR, TDDDG, AI Act,
accessibility (BFSG) and Cyber Resilience Act problems. In the same step, free text rules (no tokens) look for remote Google
Fonts, trackers and analytics, public CDNs, video and map embeds, `http://` resources, personal data in log statements, a site
without an imprint or privacy page, forms that collect contact details without a privacy note, and real personal data stored in
source. Tests and docs are skipped.

These are indicators for you to judge. They are reported as "An indicator for you to judge, not a legal verdict", the scout is told
to use *suspected* unless the code plainly shows the problem and never to write privacy text or consent wording, and they are
**never fixed automatically**: the editors only work on confirmed bugs. A fix prompt is included so you can hand a finding to an
agent yourself; it tells the agent to leave legal text as a marked TODO.

## Limits

The checks read code, not your live site, your contracts or your processes. They cannot tell whether a consent banner really blocks
a request, whether a provider agreement is in place, or whether a legal basis exists. A clean result is not a clearance.

## Tests

`node --test extensions/chat/test/loop-compliance.test.js` (redaction and rules), `extensions/chat/test/loop-engine.test.js` (no
prompt carries the address, indicators are listed and never edited, both switches off), and `npm.cmd run test:compliance-ui`
(the Loops tab and its switches, no overflow at 364 px; pictures go to the temp folder).
