//! RPCs for working across machines.
//!
//! `clanker/nodes.*` runs on the user's own computer: the machine list, connections, moving code.
//! `clanker/hub.*` and `clanker/code.*` run on a hub and are refused by an ordinary daemon. Each call
//! gets its own thread, because it may wait for a network or for Git.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::SyncSender;
use std::sync::{Arc, OnceLock};
use std::thread;
use std::time::Instant;

use clanker_protocol::{Envelope, RpcError};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::autostart::autostart;
use crate::code_sync::{
    self, SyncParams, METHOD_CODE_ATTACH, METHOD_CODE_GET, METHOD_CODE_KNOWN, METHOD_CODE_PREPARE,
    METHOD_CODE_PUT, METHOD_CODE_RESULT, METHOD_CODE_STAGE,
};
use crate::hub::Hub;
use crate::hub_care;
use crate::hub_channels::{HubChannels, METHOD_HUB_CHANNELS};
use crate::hub_chats::{HubChats, ERR_UNKNOWN_CHAT};
use crate::hub_code::{parse, to_value, ChatParams, HubCode, PrepareParams};
use crate::hub_home::HubHome;
use crate::hub_shelf::METHOD_HUB_SHELF;
use crate::hub_web::{HubWeb, METHOD_HUB_WEB};
use crate::node_info::{hub_info, ToolCache};
use crate::node_setup;
use crate::nodes::{NodeBroker, NodeRecord};
use crate::personal::{self, METHOD_HUB_PERSONAL};
use crate::project_files;
use crate::shelf_sync::{
    self, LiveSyncParams, SettingsSyncParams, ShelfParams, UsageSyncParams, VaultSyncParams,
    WipParams, WorkspaceSyncParams,
};

pub const METHOD_NODES_LIST: &str = "clanker/nodes.list";
pub const METHOD_NODES_SAVE: &str = "clanker/nodes.save";
pub const METHOD_NODES_REMOVE: &str = "clanker/nodes.remove";
pub const METHOD_NODES_OPEN: &str = "clanker/nodes.open";
pub const METHOD_NODES_CHECK: &str = "clanker/nodes.check";
pub const METHOD_NODES_INSTALL: &str = "clanker/nodes.install";
pub const METHOD_HUB_CLOUD: &str = "clanker/hub.cloud";
pub const METHOD_NODES_SEND_CODE: &str = "clanker/nodes.sendCode";
pub const METHOD_NODES_STAGE_CODE: &str = "clanker/nodes.stageCode";
pub const METHOD_NODES_FETCH_CODE: &str = "clanker/nodes.fetchCode";
pub const METHOD_NODES_DIFF_CODE: &str = "clanker/nodes.diffCode";
pub const METHOD_NODES_APPLY_CODE: &str = "clanker/nodes.applyCode";
pub const METHOD_NODES_MERGE_CODE: &str = "clanker/nodes.mergeCode";
pub const METHOD_NODES_UNDO_CODE: &str = "clanker/nodes.undoCode";
pub const METHOD_NODES_PROJECTS: &str = "clanker/nodes.projects";
pub const METHOD_NODES_PERSONAL: &str = "clanker/nodes.personal";
pub const METHOD_NODES_SEND_FILE: &str = "clanker/nodes.sendFile";
/// The same chats on every computer, see `shelf_sync`.
pub const METHOD_NODES_SHELF: &str = "clanker/nodes.shelf";
/// Near-real-time delta settings sync across computers sharing a hub.
pub const METHOD_NODES_SETTINGS: &str = "clanker/nodes.settings";
/// Seamless hub-backed WIP code handoff (clean-tree auto-apply, undo, worktree).
pub const METHOD_NODES_WIP: &str = "clanker/nodes.wip";
/// Multi-machine usage history sync across computers sharing a hub.
pub const METHOD_NODES_USAGE: &str = "clanker/nodes.usage";
/// Zero-knowledge end-to-end encrypted API key vault sync across computers sharing a hub.
pub const METHOD_NODES_VAULT: &str = "clanker/nodes.vault";
/// Ephemeral RAM-only live turn activity stream (thoughts, tool cards, viewed-image thumbs).
pub const METHOD_NODES_LIVE: &str = "clanker/nodes.live";
/// Real-time workspace state sync (prompt queues, drafts, scheduled prompts, live presence).
pub const METHOD_NODES_WORKSPACE: &str = "clanker/nodes.workspace";
pub const METHOD_HUB_INFO: &str = "clanker/hub.info";
pub const METHOD_HUB_CHATS: &str = "clanker/hub.chats";
pub const METHOD_HUB_CHAT: &str = "clanker/hub.chat";
pub const METHOD_HUB_OPEN: &str = "clanker/hub.open";
pub const METHOD_HUB_SEND: &str = "clanker/hub.send";
pub const METHOD_HUB_UPDATE: &str = "clanker/hub.update";
pub const METHOD_HUB_DELETE: &str = "clanker/hub.delete";
pub const METHOD_HUB_STOP: &str = "clanker/hub.stop";
pub const METHOD_HUB_APPROVE: &str = "clanker/hub.approve";
pub const METHOD_HUB_ANSWER: &str = "clanker/hub.answer";
pub const METHOD_HUB_SUGGEST: &str = "clanker/hub.suggest";
pub const METHOD_HUB_DECIDE: &str = "clanker/hub.decide";
pub const METHOD_HUB_HEALTH: &str = "clanker/hub.health";
pub const METHOD_HUB_BACKUP: &str = "clanker/hub.backup";
pub const METHOD_HUB_AUTOSTART: &str = "clanker/hub.autostart";
pub const METHOD_CODE_DIFF: &str = "clanker/code.diff";
pub const METHOD_CODE_REMOVE: &str = "clanker/code.remove";

/// Transfers can take minutes on a slow line. They have places of their own, so that they never keep a question to a
/// chat waiting.
const MAX_TRANSFERS: usize = 16;
const MAX_QUESTIONS: usize = 32;
const ERR_BUSY: &str = "SERVICE_BUSY";
const ERR_NOT_A_HUB: &str = "NOT_A_HUB";

/// What a hub answers. It is no broker for further computers either.
pub fn is_for_a_hub(method: &str) -> bool {
    ["clanker/hub.", "clanker/code."]
        .iter()
        .any(|p| method.starts_with(p))
}

pub fn is_remote_rpc(method: &str) -> bool {
    ["clanker/nodes.", "clanker/hub.", "clanker/code."]
        .iter()
        .any(|p| method.starts_with(p))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NodeParams {
    node_id: String,
    #[serde(default)]
    force: bool,
}

/// Without `on`: bring it up to date if it is on.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersonalParams {
    node_id: String,
    #[serde(default)]
    on: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstallParams {
    node_id: String,
    #[serde(default)]
    binaries: BTreeMap<String, String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendFileParams {
    node_id: String,
    chat_id: String,
    path: String,
    #[serde(default)]
    dir: String,
    #[serde(default)]
    project: String,
    origin: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InfoParams {
    #[serde(default)]
    refresh: bool,
}

pub struct RemoteServices {
    broker: OnceLock<NodeBroker>,
    hub: Option<HubSide>,
    tools: Arc<ToolCache>,
    transfers: AtomicUsize,
    questions: AtomicUsize,
    since: Instant,
}

/// What only a hub has.
pub struct HubSide {
    pub code: Arc<HubCode>,
    pub chats: Arc<HubChats>,
    pub web: Arc<HubWeb>,
    pub channels: Arc<HubChannels>,
}

struct Running<'a>(&'a AtomicUsize);

impl Drop for Running<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

impl RemoteServices {
    pub fn new(home: Option<HubHome>, hub: &Arc<Hub>) -> Self {
        let tools = Arc::new(ToolCache::default());
        Self {
            broker: OnceLock::new(),
            hub: home.map(|home| {
                let code = Arc::new(HubCode::new(home));
                let chats = HubChats::start(Arc::clone(&code), hub);
                hub.set_hub_chats(Arc::downgrade(&chats));
                hub_care::start(&chats, &code);
                let web = HubWeb::new(Arc::clone(&code), Arc::clone(&chats), Arc::clone(&tools));
                web.resume();
                let channels = HubChannels::start(&web);
                let _ = web.channels.set(Arc::clone(&channels));
                // Warm the tool probe cache in the background so the first hub.info / turn is instant.
                let warm_tools = Arc::clone(&tools);
                let _ = thread::Builder::new()
                    .name("clankerd-tools-warm".into())
                    .spawn(move || {
                        let _ = warm_tools.get(false);
                    });
                HubSide {
                    code,
                    chats,
                    web,
                    channels,
                }
            }),
            tools,
            transfers: AtomicUsize::new(0),
            questions: AtomicUsize::new(0),
            since: Instant::now(),
        }
    }

    pub fn broker(&self) -> &NodeBroker {
        self.broker.get_or_init(NodeBroker::default)
    }

    pub fn hub(&self) -> Option<&HubSide> {
        self.hub.as_ref()
    }

    /// Whether another machine is in use right now, so the daemon must not shut down as idle.
    pub fn is_busy(&self) -> bool {
        self.transfers.load(Ordering::SeqCst) + self.questions.load(Ordering::SeqCst) > 0
            || self.broker.get().is_some_and(|b| b.connections() > 0)
    }

    /// Takes no more work when there is none now, so that a new version can start.
    pub fn close_if_at_rest(&self) -> bool {
        !self.is_busy()
            && self
                .hub
                .as_ref()
                .is_none_or(|side| side.chats.close_if_idle())
    }

    /// Takes no more work in any case. What runs is finished.
    pub fn close(&self) {
        if let Some(side) = &self.hub {
            side.chats.close();
        }
    }

    pub fn shutdown(&self) {
        if let Some(broker) = self.broker.get() {
            broker.close_all();
        }
        if let Some(hub) = &self.hub {
            hub.web.stop();
            hub.chats.flush();
        }
    }

    pub fn submit(
        self: &Arc<Self>,
        id: String,
        method: String,
        params: Value,
        out: SyncSender<Vec<u8>>,
    ) -> bool {
        let answer = |out: &SyncSender<Vec<u8>>, id: String, result: Result<Value, RpcError>| {
            let frame = match result {
                Ok(value) => Envelope::ok_res(id, value),
                Err(error) => Envelope::err_res(id, error),
            };
            let mut bytes = serde_json::to_vec(&frame).unwrap_or_default();
            bytes.push(b'\n');
            out.send(bytes).is_ok()
        };
        fn seats<'a>(this: &'a RemoteServices, method: &str) -> (&'a AtomicUsize, usize) {
            // Of what the editor asks about other computers, only these move files.
            let moves = method.starts_with("clanker/code.")
                || matches!(
                    method,
                    METHOD_NODES_SEND_CODE
                        | METHOD_NODES_MERGE_CODE
                        | METHOD_NODES_STAGE_CODE
                        | METHOD_NODES_FETCH_CODE
                        | METHOD_NODES_SEND_FILE
                        | project_files::SEND
                        | METHOD_NODES_INSTALL
                        | METHOD_NODES_PERSONAL
                        | METHOD_NODES_SHELF
                        | METHOD_NODES_WIP
                        | METHOD_HUB_SHELF
                );
            if moves {
                (&this.transfers, MAX_TRANSFERS)
            } else {
                (&this.questions, MAX_QUESTIONS)
            }
        }
        let (taken, most) = seats(self, &method);
        if taken.fetch_add(1, Ordering::SeqCst) >= most {
            taken.fetch_sub(1, Ordering::SeqCst);
            return answer(
                &out,
                id,
                Err(RpcError::new(
                    ERR_BUSY,
                    "Too many transfers at once. Try again in a moment.",
                )),
            );
        }
        let this = Arc::clone(self);
        let spawned = thread::Builder::new()
            .name("clankerd-remote".into())
            .spawn(move || {
                let _running = Running(seats(&this, &method).0);
                let result = this.run(&method, params);
                answer(&out, id, result);
            });
        if spawned.is_err() {
            taken.fetch_sub(1, Ordering::SeqCst);
        }
        spawned.is_ok()
    }

    fn run(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        if method.starts_with("clanker/nodes.") {
            return self.on_this_computer(method, params);
        }
        let HubSide {
            code,
            chats,
            web,
            channels,
        } = self.hub.as_ref().ok_or_else(|| {
            RpcError::new(
                ERR_NOT_A_HUB,
                "This only works on a computer that runs a hub.",
            )
        })?;
        match method {
            METHOD_HUB_INFO => {
                let refresh = parse::<InfoParams>(params).unwrap_or_default().refresh;
                to_value(&hub_info(code.home(), self.tools.get(refresh)))
            }
            METHOD_HUB_CHATS => Ok(json!({ "chats": chats.list()? })),
            METHOD_HUB_CHAT => chats.get(&parse(params)?),
            METHOD_HUB_OPEN => chats.open(parse(params)?),
            METHOD_HUB_SEND => to_value(&chats.send(parse(params)?)?),
            METHOD_HUB_UPDATE => chats.update(parse(params)?),
            METHOD_HUB_DELETE => {
                // Usually the result stays for a while, in case the deletion was a mistake.
                let forever = params["forever"] == true;
                let p: ChatParams = parse(params)?;
                // Nothing starts in its folder while that goes away.
                let _held = chats.hold(&p.chat_id)?;
                let done = chats.delete(&p.chat_id);
                // A first try may have ended half-way, so the rest goes even when the chat is gone already.
                if done.as_ref().is_err_and(|e| e.code != ERR_UNKNOWN_CHAT) {
                    return done;
                }
                web.chat_gone(&p.chat_id)?;
                let gone = code.remove(&p)?;
                if forever {
                    code.erase(&p.chat_id)?;
                    return done;
                }
                done.map(|mut done| {
                    for key in ["kept", "keptIn"] {
                        if !gone[key].is_null() {
                            done[key] = gone[key].clone();
                        }
                    }
                    done
                })
            }
            METHOD_HUB_STOP => chats.stop(&parse::<ChatParams>(params)?.chat_id),
            METHOD_HUB_APPROVE => chats.approve(parse(params)?),
            METHOD_HUB_ANSWER => chats.answer(parse(params)?),
            METHOD_HUB_SUGGEST => chats.suggest(parse(params)?),
            METHOD_HUB_HEALTH => Ok(hub_care::health(chats, code, self.since)),
            METHOD_HUB_BACKUP => {
                let to = params["to"].as_str().unwrap_or_default();
                hub_care::backup(code, Some(chats), Path::new(to))
                    .map_err(|e| RpcError::new("BACKUP", e))
            }
            METHOD_HUB_AUTOSTART => {
                let on = params.get("on").and_then(Value::as_bool);
                to_value(&autostart(code.home(), on)?)
            }
            METHOD_HUB_WEB => web.handle(params),
            METHOD_HUB_CHANNELS => channels.handle(params),
            METHOD_HUB_PERSONAL => personal::handle(code, params),
            METHOD_HUB_SHELF => code.shelf.handle(params, || {
                let rules = code.rules.now()?;
                code.check_known_space(&rules)
            }),
            METHOD_HUB_CLOUD => chats.cloud(parse(params)?),
            METHOD_HUB_DECIDE => chats.decide(parse(params)?),
            METHOD_CODE_KNOWN => to_value(&code.known(parse(params)?)?),
            METHOD_CODE_PUT => code.put(parse(params)?),
            METHOD_CODE_STAGE => to_value(&code.stage(parse(params)?)?),
            METHOD_CODE_PREPARE => {
                let p: PrepareParams = parse(params)?;
                // Files must not change under an agent that is working on them, and none may start meanwhile.
                let _held = chats.hold(&p.chat_id)?;
                to_value(&code.prepare(p)?)
            }
            METHOD_CODE_RESULT => to_value(&code.result(parse(params)?)?),
            project_files::READ => project_files::read(code, parse(params)?),
            project_files::REQUEST => chats.request_file(params),
            project_files::ANSWER => chats.file_answer(params),
            METHOD_CODE_GET => code.get(parse(params)?),
            METHOD_CODE_DIFF => code.diff(parse(params)?),
            METHOD_CODE_ATTACH => code.attach(parse(params)?),
            METHOD_CODE_REMOVE => {
                let p: ChatParams = parse(params)?;
                let _held = chats.hold(&p.chat_id)?;
                code.remove(&p)
            }
            _ => Err(unknown(method)),
        }
    }

    /// The user's skills and instructions on that computer: turned on or off, or brought up to date.
    fn personal(&self, p: &PersonalParams) -> Result<Value, RpcError> {
        let broker = self.broker();
        let remember = |on: bool| broker.set_personal(&p.node_id, on);
        if !p.on.unwrap_or(broker.get(&p.node_id)?.personal) {
            // Off counts at once, even when that computer cannot be reached to tidy up.
            remember(false)?;
            let done = match p.on {
                Some(_) => broker.with_link(&p.node_id, personal::take_away),
                None => Ok(json!({})),
            };
            return match done {
                Err(e) if e.code != personal::ERR_OTHER_SOURCE => Err(e),
                Ok(mut done) => {
                    done["on"] = json!(false);
                    Ok(done)
                }
                Err(_) => Ok(json!({ "on": false })),
            };
        }
        let take = p.on.is_some();
        match broker.with_link(&p.node_id, |link| personal::send(link, take)) {
            Ok(mut done) => {
                remember(true)?;
                done["on"] = json!(true);
                Ok(done)
            }
            // Another computer took over since. Two of them would undo each other's files for ever.
            Err(e) if e.code == personal::ERR_OTHER_SOURCE => {
                remember(false)?;
                Err(e)
            }
            Err(e) => Err(e),
        }
    }

    fn on_this_computer(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        let broker = self.broker();
        match method {
            METHOD_NODES_LIST => Ok(
                json!({ "nodes": broker.list()?, "version": env!("CARGO_PKG_VERSION"), "platform": crate::node_info::platform() }),
            ),
            METHOD_NODES_SAVE => to_value(&broker.save(parse::<NodeRecord>(params)?)?),
            METHOD_NODES_REMOVE => {
                let id = parse::<NodeParams>(params)?.node_id;
                Ok(json!({ "removed": broker.remove(&id)? }))
            }
            METHOD_NODES_OPEN => {
                let p = parse::<NodeParams>(params)?;
                if p.force {
                    broker.clear_unreachable(&p.node_id);
                }
                to_value(&broker.open(&p.node_id)?)
            }
            METHOD_NODES_CHECK => {
                let id = parse::<NodeParams>(params)?.node_id;
                broker.clear_unreachable(&id);
                broker.with_link(&id, |link| {
                    link.call(METHOD_HUB_INFO, json!({ "refresh": true }))
                })
            }
            METHOD_NODES_INSTALL => {
                let p: InstallParams = parse(params)?;
                broker.drop_pooled(&p.node_id);
                let node = node_setup::install(&broker.get(&p.node_id)?, &p.binaries)?;
                broker.drop_pooled(&p.node_id);
                to_value(&broker.save(node)?)
            }
            METHOD_NODES_PERSONAL => self.personal(&parse(params)?),
            METHOD_NODES_SHELF => {
                let p: ShelfParams = parse(params)?;
                shelf_sync::handle(&p, |work| broker.with_link(&p.node_id, work))
            }
            METHOD_NODES_SETTINGS => {
                let p: SettingsSyncParams = parse(params)?;
                shelf_sync::handle_settings(&p, |work| broker.with_link(&p.node_id, work))
            }
            METHOD_NODES_WIP => {
                let p: WipParams = parse(params)?;
                shelf_sync::handle_wip(&p, |work| broker.with_link(&p.node_id, work))
            }
            METHOD_NODES_USAGE => {
                let p: UsageSyncParams = parse(params)?;
                shelf_sync::handle_usage(&p, |work| broker.with_link(&p.node_id, work))
            }
            METHOD_NODES_VAULT => {
                let p: VaultSyncParams = parse(params)?;
                shelf_sync::handle_vault(&p, |work| broker.with_link(&p.node_id, work))
            }
            METHOD_NODES_LIVE => {
                let p: LiveSyncParams = parse(params)?;
                shelf_sync::handle_live(&p, |work| broker.with_link(&p.node_id, work))
            }
            METHOD_NODES_WORKSPACE => {
                let p: WorkspaceSyncParams = parse(params)?;
                shelf_sync::handle_workspace(&p, |work| broker.with_link(&p.node_id, work))
            }
            METHOD_NODES_PROJECTS => Ok(code_sync::project_keys(&parse(params)?)),
            METHOD_NODES_SEND_CODE | METHOD_NODES_STAGE_CODE => {
                let p: SyncParams = parse(params)?;
                broker.with_link(&p.node_id, |link| {
                    code_sync::send(link, &p, method == METHOD_NODES_STAGE_CODE)
                })
            }
            METHOD_NODES_FETCH_CODE => {
                let p: SyncParams = parse(params)?;
                broker.with_link(&p.node_id, |link| code_sync::fetch(link, &p))
            }
            METHOD_NODES_SEND_FILE | project_files::SEND => {
                let p: SendFileParams = parse(params)?;
                let source;
                let path = if method == project_files::SEND {
                    source = project_files::source(
                        Path::new(&p.dir),
                        &p.project,
                        p.origin.as_deref(),
                        &p.path,
                    )?;
                    source.as_path()
                } else {
                    Path::new(&p.path)
                };
                let name = path
                    .file_name()
                    .map_or_else(String::new, |n| n.to_string_lossy().into_owned());
                broker.with_link(&p.node_id, |link| {
                    let upload = code_sync::upload(link, path)?;
                    link.call(
                        METHOD_CODE_ATTACH,
                        json!({ "chatId": p.chat_id, "name": name, "upload": upload }),
                    )
                })
            }
            METHOD_NODES_DIFF_CODE => code_sync::diff(&parse(params)?),
            METHOD_NODES_APPLY_CODE => code_sync::apply(&parse(params)?),
            METHOD_NODES_MERGE_CODE => code_sync::merge(parse(params)?),
            METHOD_NODES_UNDO_CODE => code_sync::undo(&parse(params)?),
            _ => Err(unknown(method)),
        }
    }
}

fn unknown(method: &str) -> RpcError {
    RpcError::new("UNKNOWN_METHOD", format!("unknown method {method}"))
}
