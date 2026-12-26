# Selling hosting

Decision paper for SERVER-01 · 2026-12-26 · Nothing here is on sale. It follows four rounds of a council review by Claude Opus 5.6, GPT 6.3 Astra and Gemini 4 Neon and the changes made after each. Not legal advice.

**Every customer gets a computer of their own (a virtual machine) that runs the same hub as a home server. Growing means more such machines, not a bigger hub.**

## Why one machine per customer

Agents run any program they like. A program an agent starts has the rights of the hub's user: it can read the hub's folder, use its key, answer the hub's own questions and read the sign-ins of the tools. On your own computer that is the same as with every agent tool. Between two customers it would be a disaster. So:

- Never put two customers into one hub, one user or one container host without a virtual machine in between.
- Inside one company's machine, everybody with owner rights can reach everything. Several departments with secrets from each other need several machines.
- Namespaces (`bwrap`) are not the answer inside a machine. Tried on 2026-12-26: they break the tools' own sandboxes on Kubuntu and are forbidden in the Debian container on Unraid.

This also keeps growth simple. There is no shared database, no shared queue and no service that all customers depend on.

```mermaid
flowchart LR
  a[Customer A: editor, phone] --> ra[Machine A: hub, agents, own sign-ins, own disk]
  b[Customer B: editor, phone] --> rb[Machine B: hub, agents, own sign-ins, own disk]
  c[Control service: accounts, bills, versions, health] -. no chats, code or sign-ins .-> ra
  c -.-> rb
```

## What one hub carries

Measured on 2026-12-26 with stand-ins instead of real agents (`core/clankerd/tests/hub_load.rs`, release build, laptop, NVMe disk): 300 stored chats, 1 MB of history in every busy chat, and four clients at once, three of which keep changing one chat of 1 MB.

| | 12 agents at once | 30 agents at once |
|---|---|---|
| Memory of the hub | 51 MB | 118 MB |
| Listing all chats, median / p99 | 2.1 / 2.7 ms | 2.3 / 6.3 ms |
| Saving a change in a small chat, median / p99 | 1.2 / 2.0 ms | 1.2 / 5.7 ms |
| Saving a change in a chat of 1 MB, median / p99 | 3.8 / 9.7 ms | 4.3 / 14 ms |
| Slowest single answer | 37 ms | 44 ms |

An earlier version of this table named smaller numbers. It was measured in memory instead of on a disk, with small chats and one client.

The hub is not the limit. The agents' own programs and what they build (compilers, tests, browsers) decide the size of the machine. **Not measured yet:** memory and processor time of real turns. Measure them in the pilot before setting a price.

All three reviewers suggested a database. The numbers above don't call for one, and files keep backup, repair and moving simple. Look at it again when one hub has more than about 5,000 chats, listing takes longer than 50 ms, or chats grow far beyond 1 MB: every change writes the whole chat again.

## What the hub can do for this now

| Need | How |
|---|---|
| Limits per machine | A rules file named in `CLANKER_HUB_RULES`: agents at once, disk space, free space, allowed tools, most permission, folders, a check for every message. A named file that can't be read or is gone stops new work. The disk limit is counted every five minutes, so a hosted machine needs a quota of the system as well |
| Is it well? | `clankerd hub health` prints numbers without content and ends with 0 or 1, for a monitor or a container's health check |
| Who did what? | A record per month in `~/.clanker/hub/record/`: starts, ends, approvals, devices, deletions. Never the text of a message |
| Copy and move | `clankerd hub backup DIR` and `restore DIR`. Works while agents run: each chat is copied together with its own files, its last commit and what no Git result contains (new secret files, large files, nested repositories), so a copy must be encrypted. A list of all files shows whether it is whole. One chat that can't be restored doesn't stop the others. A restore that fails leaves an empty hub, so it can be repeated. Without sign-ins, keys and connected phones, so the customer signs in and connects them again |
| Deleting | A deleted chat's result stays 30 days (can be changed), then it goes. `forever` on `clanker/hub.delete` takes the chat, its files, its branch and its result at once. **Not at once:** when another chat uses the same project, Git drops the contents about a day later. **Not at all:** the tools' own session files (such as `~/.claude`), branches an agent made itself while other chats use the project, the entry in the record, and copies. A promise to a customer has to name these, or the whole machine is deleted |
| Updates | A busy hub makes room for a new version as soon as nothing runs, and starts it itself. A message that comes in this moment is refused and sent again by the editor. As a system service it stays one |

The rules file binds everybody who uses the hub through Clanker. `promptCheck` sees every message, the text for a new session and an imported conversation, not what an agent reads later. An agent on the same machine could change the file. A hosted machine therefore keeps it in a folder only the administrator can write.

## Growing

Judgement of the reviewers, not measurements:

| Customers | What breaks first | What to build then |
|---|---|---|
| Up to 10 | your time | A script that sets up a machine, a tested restore, alerts, contracts |
| Up to 100 | updates and support by hand | Automatic setup, updates in stages with a way back, usage counters, a status page |
| Up to 1,000 | SSH and Tailscale as a first step for customers, cost of idle machines, abuse | A relay to which every machine connects outwards, sleeping and waking machines, someone on call |
| Above that | one person | A partner's platform for the machines, or staff |

**Not now:** a hub for several customers, Kubernetes, reselling model usage, a messenger of our own, more provider clouds.

## What the providers allow

Checked at the source on 2026-12-26 where a quote is given. No provider has cleared Clanker, and nobody can promise that no account is ever blocked. "Ask" means: don't sell it without a written answer.

| | Customer's own computer | Rented machine for one customer, who signs in | Several customers on one hub |
|---|---|---|---|
| Claude Code | yes; accept the Commercial Terms before Clanker costs money | **yes, on conditions** | no |
| Codex | yes; **ask** once Clanker costs money | **ask** | no |
| Antigravity | yes | **ask** | no |
| Copilot | yes | **ask** | no |

- **Anthropic** names this case: running Claude Code "in your products or services (e.g. in hosted sandboxes …) requires agreeing to our Commercial Terms of Service". The program stays unmodified with every way to sign in, and "customers may not pay for, resell, or intermediate Claude usage on their end users' behalf". Its rules don't "prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code" ([source](https://code.claude.com/docs/en/legal-and-compliance)). They also forbid to "collect, store, or intermediate" sign-ins, and a sign-in lies on the disk of the rented machine, so ask about exactly that. "Claude" and the logo may not be part of the product's name. The [Commercial Terms](https://www.anthropic.com/legal/commercial-terms) also forbid using the services to build a competing product, so ask whether an editor for several vendors' agents counts as one.
- **OpenAI**: "If you're building a paid or remotely hosted app, join the waitlist to request access before offering it to users" ([source](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt)). That page is about apps with their own ChatGPT sign-in. Clanker uses Codex's own, so it may not apply, but **the question also concerns a paid Clanker without hosting**.
- **Google** allows "running the unmodified Antigravity harness through its supported interfaces" and forbids "sharing, pooling, or reselling individual entitlements across multiple users". Hosting isn't mentioned ([source](https://antigravity.google/terms/)).
- **GitHub** allows unmodified copies of the Copilot tool "solely as part of an application or service" ([source](https://raw.githubusercontent.com/github/copilot-cli/main/LICENSE.md)). The application must add something of its own, and the license and notices go along. Whether that covers a rented machine isn't stated.
- **API keys:** the customer's own key on the customer's own machine is the safest way for companies. Never put our key into a customer's machine.

### Question to send to each provider

> We offer a paid editor extension that starts your unmodified command line tool. We would also like to rent each customer a virtual machine of their own on which that tool is installed. The customer signs in through your own sign-in. We never send the sign-in anywhere or use it ourselves. The extension reads the tool's local sign-in file on the customer's computer to show the account and plan. On the rented machine the sign-in is stored on a disk we operate. The customer sends messages from an editor or phone, may queue several, and may accept suggestions from colleagues. Usage is billed by you to the customer.
>
> 1. Is this allowed with individual plans, with business plans, and with the customer's API key?
> 2. Do we need an agreement with you, for the extension alone and for the rented machine?
> 3. May the customer accept suggestions from people without a plan of their own?
> 4. Does an editor that starts the tools of several vendors count as a competing product under your terms?

## Duties in Germany and the EU

From the reviewers' reading. Have a lawyer check all of it before the first contract.

- **Data protection:** a processing contract with every customer and with the data centre, a list of subprocessors, deletion and return at the end, tested restore, notice of a breach. The home server is not a place for customers' data.
- **Switching (Data Act):** customers can take their data along and leave. `hub backup` is the technical part. The rules have applied since 2025-09-12; from 2027-01-12 no fee may be charged for switching.
- **Illegal content (Digital Services Act):** a contact address, a way to report, and reasons when something is blocked or removed.
- **Security of products (Cyber Resilience Act):** reporting of exploited weaknesses and severe incidents has applied since 2026-09-11 (first notice within 24 hours), the rest from 2027-12-11. A paid extension is software placed on the market, so expect it to concern Clanker even without hosting.
- **AI Act:** find out which role Clanker has, and what follows from it.
- **Selling:** imprint, terms, rules for abuse. Selling to companies only at first avoids most consumer rules.
- **Liability:** talk to a tax adviser about a company form and an insurer before hosting strangers' code.

## Order

1. Release remote and cloud for own computers, free of charge.
2. Send the question above to all four. Before Clanker costs money: accept Anthropic's Commercial Terms and have OpenAI's answer.
3. Separate the agents from the hub on hosted machines: two users, and new owner devices need a yes from an existing one. The reviewers want this before the first pilot, because an agent could otherwise answer the hub's own questions.
4. Pilot with two or three companies you know, each with a machine at a European data centre and their own API keys. Before it starts: contracts, a quota of the system, encrypted copies and a restore rehearsed from a busy hub. Measure real usage.
5. Relay, setup script and control service.
6. Open sale.
