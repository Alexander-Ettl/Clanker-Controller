# Personal cloud and mobile clients

Planning reference for SERVER-01, LAB-10 and LAB-13 · 2026-12-21

**Start with a user-owned host that can keep a job alive when the phone disconnects.** Keep history there, give the phone one connection and rent extra compute only for tasks that need it. Test demand with the [existing web companion](../wiki/integrations/remote-and-editor-bridges.md) before committing to two native apps or a hosted service. This is a proposal for after the [V1 freeze](../v1-strategy.md#product-boundaries--market-fit-2026-12-15).

## What the cloud discussion establishes

Source: [Everything I Hate About T3 Code](https://youtu.be/8m89zd891xo), published December 20, 2026. This summary uses YouTube’s original English automatic captions. The timestamps link to the discussion. Product behavior and review experiences describe that recording, and the recommendations below are for Clanker.

| Topic | What happened | Implication for Clanker |
|---|---|---|
| [Adding machines · 21:12](https://youtu.be/8m89zd891xo?t=1272) | A new machine lacked the expected preferences and grouping feature. A child thread ran but appeared missing from the group. | Before dispatch, show the selected machine, project root and any missing capability. Separate shared preferences from local paths, permissions and credentials. |
| [Phone connectivity · 23:35](https://youtu.be/8m89zd891xo?t=1415) | A phone on a weak connection had to establish sessions with about 20 hosts. A single coordinating peer with cached state and a transferable role was proposed. | Try one connection to a designated host. Mark stale results and show which machines are unreachable. Decide how ownership transfers before allowing another host to dispatch jobs. |
| [T3 Cloud · 42:37](https://youtu.be/8m89zd891xo?t=2557) | One-click hosted execution was still a proposal. If a sandbox owns the only copy of a thread, suspending it also hides the history. The proposed always-on service would retain a SQLite work index and snapshot versions, then start workers on demand. | Persist the conversation, run state, approvals and artifact references outside the worker. Record the repo revision, tools, skills and settings needed to reproduce a run. SQLite is one option. |
| [Existing setup · 45:46](https://youtu.be/8m89zd891xo?t=2746) | An agent on an always-on personal machine sent expensive tasks such as performance tests to temporary machines over SSH. The agent and its provider sign-in stayed on the personal host. | Evaluate remote build and test jobs first. Send only the requested inputs, collect logs and outputs before teardown, and expire idle workers. |
| [Costs · 48:12](https://youtu.be/8m89zd891xo?t=2892) | Reusing an existing computer reduces the need to pay continuously for a VM. Hosted execution would need funding. | Ask pilot users whether they need laptop-off continuity, faster compute or fully managed hosting. Price storage, runtime and model usage separately. Set a spend limit before launching a paid job. |

**Provider access is a separate decision.** [The credential discussion](https://youtu.be/8m89zd891xo?t=2641) raises a risk in cloning a personal CLI login into a fleet. Exclude credentials from snapshots. Check provider, plan, user and execution location before offering managed runs. [Anthropic’s authentication rules](https://code.claude.com/docs/en/legal-and-compliance) restrict third-party use of subscription credentials. [Codex authentication guidance](https://developers.openai.com/codex/auth/) recommends API keys for programmatic CLI jobs. Neither SSH nor an owner clicking Send establishes that every provider permits a particular service.

## Mobile release and review risks

The [mobile example at 31:00](https://youtu.be/8m89zd891xo?t=1860) involved flickering prompt suggestions. A small native fix needed a new build, so a client-side mitigation was used instead. A [desktop simulator shown through the phone](https://youtu.be/8m89zd891xo?t=1986) also created confusion about where code ran. The reported delays and unclear review feedback on both stores are individual experiences. They do not establish standard review times or a blanket ban on coding clients.

| Risk | Published constraint | Planning response |
|---|---|---|
| iPhone app classification | [Apple guidelines 2.5.2, 4.2 and 4.2.7](https://developer.apple.com/app-store/review/guidelines/) restrict downloaded code that changes app functionality and require more than a repackaged website. Specific remote desktop mirrors can face user-owned host, local-network and host-rendering requirements. The rule also flags cloud thin clients. | Document exactly what runs on the phone and on the host. Provide a working review setup and an annotated simulator example. Evaluate a companion with native job status, file review and markup. Renaming it a remote desktop client offers no guarantee. |
| Android updates | [Google Play’s device and network abuse policy](https://support.google.com/googleplay/android-developer/answer/16559646?hl=en) restricts self-updates and executable downloads outside Play. Its limited interpreter exception still carries policy obligations. [Review processing](https://support.google.com/googleplay/android-developer/answer/9859654?hl=en) can take hours to seven days, occasionally longer. | Keep project code on the host. Ship native changes through Play, budget review time and test the previous store build against the current daemon. |
| Version drift and recovery | [Apple phased releases](https://developer.apple.com/help/app-store-connect/update-your-app/release-a-version-update-in-phases/) optionally spread automatic delivery over seven days. [Reverting a released version](https://developer.apple.com/help/app-store-connect/update-your-app/create-a-new-version/) requires another submission. [Expo runtime versions](https://docs.expo.dev/eas-update/runtime-versions/) constrain which updates a native build can run. | Negotiate capabilities on connect. Keep a compatibility path for older clients and a server-side way to disable a broken feature. If using Expo, target only compatible runtimes and review each update against store rules. |

### Tests before a mobile beta

1. Pair the web companion with one host. Start a test job, switch from Wi-Fi to cellular, disconnect, then reconnect. Verify one run, ordered replay and no repeated approval.
2. Stop the worker and restart the coordinator. Verify that history, logs and artifacts remain accessible. Surface uncertain job status before retrying. Revoke the phone and verify that reconnect fails.
3. Keep the previous phone build installed while upgrading the host and providers. Unsupported actions should be disabled with an explanation. An unfamiliar approval request must never be treated as consent.

## Other lessons from the recording

- [Review automation · 01:47](https://youtu.be/8m89zd891xo?t=107) — The sponsored example used file filters, limited tools and per-review budgets. Evaluate these controls independently of the vendor.
- [Voice · 03:32](https://youtu.be/8m89zd891xo?t=212) — Measure partial-result latency, punctuation and correction effort for local dictation. Hosted two-way voice adds operating costs and a decision about where audio goes.
- [Orchestration · 07:51](https://youtu.be/8m89zd891xo?t=471) — Keep the main conversation prominent. Route routine child updates to a separate progress view so they cannot interrupt a direct reply. Distinguish a finished child from a finished group.
- [Team handoffs · 14:50](https://youtu.be/8m89zd891xo?t=890) — Let guests suggest a message that the owner can edit, send or dismiss. Keep commenting separate from permission to spend model credits or execute work. Reuse [bounded handoffs](bounded-handoffs.md).
- [Computer control · 25:22](https://youtu.be/8m89zd891xo?t=1522) — Check which tools each host supports. Release control when a thread stops or crashes so other jobs can proceed.
- [GitHub · 36:15](https://youtu.be/8m89zd891xo?t=2175) — Repeated reads can exhaust API budgets before agents finish triage. Share cached status across clients, reserve capacity for writes and test update discovery when newer previews push a nightly off the first page.
