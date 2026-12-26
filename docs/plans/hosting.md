# Selling hosting

Decision paper for SERVER-01 · 2026-12-26 · Nothing here is on sale. It follows a council review by Claude Opus 5.6, GPT 6.3 Astra and Gemini 4 Neon and the changes made after it. Not legal advice.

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

Measured on 2026-12-26 with stand-ins instead of real agents, 300 stored chats and 1 MB of history in every busy chat (`core/clankerd/tests/hub_load.rs`, release build, laptop):

| | 12 agents at once | 30 agents at once |
|---|---|---|
| Memory of the hub | 34 MB | 69 MB |
| Listing all chats, median | 2.2 ms | 2.3 ms |
| Saving a change, median | 0.35 ms | 0.35 ms |
| Written to disk in about 8 seconds | 30 MB (66 before the review) | 69 MB (158 before) |

The hub is not the limit. The agents' own programs and what they build (compilers, tests, browsers) decide the size of the machine. **Not measured yet:** memory and processor time of real turns. Measure them in the pilot before setting a price.

All three reviewers suggested a database. The numbers above don't call for one, and files keep backup, repair and moving simple. Look at it again when one hub has more than about 5,000 chats or listing takes longer than 50 ms.

## What the hub can do for this now

| Need | How |
|---|---|
| Limits per machine | A rules file named in `CLANKER_HUB_RULES`: agents at once, disk space, free space, allowed tools, most permission, folders, a check for every message. A file that can't be read stops new work |
| Is it well? | `clankerd hub health` prints numbers without content and ends with 0 or 1, for a monitor or a container's health check |
| Who did what? | A record per month in `~/.clanker/hub/record/`: starts, ends, approvals, devices, deletions. Never the text of a message |
| Copy and move | `clankerd hub backup DIR` and `restore DIR`. Without sign-ins and keys, so the customer signs in again |
| Deleting | A deleted chat's result stays 30 days (can be changed), then it goes. `forever` on `clanker/hub.delete` takes everything at once |
| Updates | A busy hub makes room for a new version as soon as nothing runs, and starts it itself |

The rules file binds everybody who uses the hub through Clanker. An agent on the same machine could change it. A hosted machine therefore keeps it in a folder only the administrator can write.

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

Checked at the source on 2026-12-26 where a quote is given. "Ask" means: don't sell it without a written answer.

| | Customer's own computer | Rented machine for one customer, who signs in | Several customers on one hub |
|---|---|---|---|
| Claude Code | yes | **yes, on conditions** | no |
| Codex | yes; **ask** once Clanker costs money | **ask** | no |
| Antigravity | yes | **ask** | no |
| Copilot | yes | **ask** | no |

- **Anthropic** names this case: running Claude Code "in your products or services (e.g. in hosted sandboxes …) requires agreeing to our Commercial Terms of Service". The program stays unmodified with every way to sign in, and "customers may not pay for, resell, or intermediate Claude usage on their end users' behalf". Its rules don't "prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code" ([source](https://code.claude.com/docs/en/legal-and-compliance)). They also forbid to "collect, store, or intermediate" sign-ins, and a sign-in lies on the disk of the rented machine, so ask about exactly that. "Claude" and the logo may not be part of the product's name.
- **OpenAI**: "If you're building a paid or remotely hosted app, join the waitlist to request access before offering it to users" ([source](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt)). That page is about apps with their own ChatGPT sign-in. Clanker uses Codex's own, so it may not apply, but **the question also concerns a paid Clanker without hosting**.
- **Google** allows "running the unmodified Antigravity harness through its supported interfaces" and forbids "sharing, pooling, or reselling individual entitlements across multiple users". Hosting isn't mentioned ([source](https://antigravity.google/terms/)).
- **GitHub** allows unmodified copies of the Copilot tool "solely as part of an application or service" ([source](https://raw.githubusercontent.com/github/copilot-cli/main/LICENSE.md)). Whether that covers a rented machine isn't stated.
- **API keys:** the customer's own key on the customer's own machine is the safest way for companies. Never put our key into a customer's machine.

### Question to send to each provider

> We offer a paid editor extension that starts your unmodified command line tool. We would also like to rent each customer a virtual machine of their own on which that tool is installed. The customer signs in through your own sign-in. We never read, copy or use the sign-in, but it is stored on a disk we operate. The customer sends messages from an editor or phone, may queue several, and may accept suggestions from colleagues. Usage is billed by you to the customer.
>
> 1. Is this allowed with individual plans, with business plans, and with the customer's API key?
> 2. Do we need an agreement with you, for the extension alone and for the rented machine?
> 3. May the customer accept suggestions from people without a plan of their own?

## Duties in Germany and the EU

From the reviewers' reading. Have a lawyer check all of it before the first contract.

- **Data protection:** a processing contract with every customer and with the data centre, a list of subprocessors, deletion and return at the end, tested restore, notice of a breach. The home server is not a place for customers' data.
- **Switching (Data Act):** customers can take their data along and leave. `hub backup` is the technical part.
- **Illegal content (Digital Services Act):** a contact address and a way to report.
- **Security of products (Cyber Resilience Act):** reporting of exploited weaknesses has applied since 2026-09-11, the rest from 2027-12-11. It may also concern the extension itself.
- **Selling:** imprint, terms, rules for abuse. Selling to companies only at first avoids most consumer rules.
- **Liability:** talk to a tax adviser about a company form and an insurer before hosting strangers' code.

## Order

1. Send the question above to all four, and accept Anthropic's Commercial Terms before a paid version.
2. Release remote and cloud for own computers. This needs none of the rest.
3. Pilot with two or three companies you know, each with a machine at a European data centre and their own API keys. Measure real usage.
4. Separate the agents from the hub on hosted machines: two users, and new owner devices need a yes from an existing one.
5. Relay, setup script and control service.
6. Open sale.
