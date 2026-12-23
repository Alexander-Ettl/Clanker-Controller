//! Bounded std-thread worker pool for `clanker/*` daemon service RPCs (CORE-01 Tier 1 & Tier 2).
//!
//! Executing bulk CPU/file work (cross-chat search, usage history aggregation, batch costing,
//! durable chat snapshots, scheduler evaluation, and Tokio HTTP remote gateway lifecycle)
//! off the connection's reader loop guarantees that streaming events, `stop_turn`, and
//! `respond_approval` are never delayed behind heavy queries.

use std::path::Path;
use std::sync::mpsc::{self, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::UNIX_EPOCH;

use clanker_core::chat_store::DaemonChatStore;
use clanker_core::cost::{parse_usage_input, turn_cost};
use clanker_core::external_sessions::{
    import_external_session, scan_external_sessions, ExternalImportRequest, ExternalScanRequest,
};
use clanker_core::projects::{load_projects, save_projects};
use clanker_core::routine_reducer::{reduce_routine, RoutineEvent, RoutineRun};
use clanker_core::scaffolding::{
    audit_scaffolding, current_utc_ym, load_events_file, load_rules_file, parse_rules_value,
    TelemetryEvent,
};
use clanker_core::scheduler::{evaluate_file, list_tasks, remove_task, upsert_task};
use clanker_core::search::DaemonSearchIndex;
use clanker_core::usage_history::DaemonUsageCache;
use clanker_core::workspace_fingerprint::fingerprint_workspace;
use clanker_protocol::{
    AgentBridgeStartParams, ChatDeleteParams, ChatDeleteResult, ChatLoadParams, ChatLoadResult,
    ChatSaveParams, ChatSaveResult, ChatsListParams, CostBatchEntry, CostBatchParams,
    CostBatchResult, Envelope, GatewayStartParams, ProjectsListParams, ProjectsSaveParams,
    RoutineReduceParams, RoutineReduceResult, RpcError, ScaffoldingAuditParams,
    SchedulerEvaluateParams, SchedulerListParams, SchedulerRemoveParams, SchedulerUpsertParams,
    SearchMessagesParams, ServiceCapabilities, ServicePingResult, UsageSummarizeParams,
    WorkspaceFingerprintParams, METHOD_AGENT_BRIDGE_START, METHOD_AGENT_BRIDGE_STATUS,
    METHOD_AGENT_BRIDGE_STOP, METHOD_CHATS_DELETE, METHOD_CHATS_LIST, METHOD_CHATS_LOAD,
    METHOD_CHATS_SAVE, METHOD_COST_BATCH, METHOD_DOTS_DISPATCH_BATCH, METHOD_DOTS_GITHUB_PREVIEW,
    METHOD_DOTS_GITHUB_REVIEW, METHOD_DOTS_GITHUB_STAGE, METHOD_DOTS_LAND_TASK,
    METHOD_DOTS_PREVIEW_BATCH, METHOD_EXTERNAL_SESSIONS_IMPORT, METHOD_EXTERNAL_SESSIONS_SCAN,
    METHOD_GATEWAY_START, METHOD_GATEWAY_STATUS, METHOD_GATEWAY_STOP, METHOD_PROJECTS_LIST,
    METHOD_PROJECTS_SAVE, METHOD_ROUTINE_REDUCE, METHOD_SCAFFOLDING_AUDIT,
    METHOD_SCHEDULER_EVALUATE, METHOD_SCHEDULER_LIST, METHOD_SCHEDULER_REMOVE,
    METHOD_SCHEDULER_UPSERT, METHOD_SEARCH_MESSAGES, METHOD_SERVICE_PING, METHOD_USAGE_SUMMARIZE,
    METHOD_WORKSPACE_FINGERPRINT,
};
use serde_json::{json, Value};

use crate::agent_bridge::AgentBridgeManager;
use crate::frames::ERR_INVALID_PARAMS;
use crate::remote_gateway::{GatewayManager, GatewayShared};

const WORKER_COUNT: usize = 4;
const QUEUE_CAPACITY: usize = 64;
const ERR_SERVICE_BUSY: &str = "SERVICE_BUSY";
const ERR_SERVICE_IO: &str = "SERVICE_IO";

struct ServiceJob {
    id: String,
    method: String,
    params: Value,
    reply_to: SyncSender<Vec<u8>>,
}

struct SharedServices {
    data: Arc<GatewayShared>,
    gateway: Mutex<GatewayManager>,
    agent_bridge: Mutex<AgentBridgeManager>,
}

impl Default for SharedServices {
    fn default() -> Self {
        Self {
            data: Arc::new(GatewayShared {
                search: Mutex::new(DaemonSearchIndex::default()),
                usage: Mutex::new(DaemonUsageCache::default()),
                chats: Mutex::new(DaemonChatStore::default()),
            }),
            gateway: Mutex::new(GatewayManager::default()),
            agent_bridge: Mutex::new(AgentBridgeManager::default()),
        }
    }
}

/// Bounded multi-threaded pool serving `clanker/*` RPC calls inside `clankerd`.
pub struct ServicePool {
    tx: Option<SyncSender<ServiceJob>>,
    workers: Vec<JoinHandle<()>>,
    state: Arc<SharedServices>,
}

impl ServicePool {
    pub fn start() -> Self {
        let (tx, rx) = mpsc::sync_channel::<ServiceJob>(QUEUE_CAPACITY);
        let shared_rx = Arc::new(Mutex::new(rx));
        let state = Arc::new(SharedServices::default());
        let mut workers = Vec::with_capacity(WORKER_COUNT);
        for idx in 0..WORKER_COUNT {
            let rx = Arc::clone(&shared_rx);
            let state = Arc::clone(&state);
            if let Ok(handle) = thread::Builder::new()
                .name(format!("clankerd-svc-{idx}"))
                .spawn(move || loop {
                    let job = {
                        let guard = rx.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                        guard.recv()
                    };
                    let Ok(job) = job else { break };
                    let response = execute_service_job(&state, &job.id, &job.method, job.params);
                    let mut bytes = serde_json::to_vec(&response)
                        .expect("serializing service Envelope cannot fail");
                    bytes.push(b'\n');
                    // Worker runs off the reader loop, so blocking briefly on a full client
                    // outbound buffer preserves the RPC reply instead of dropping it silently.
                    let _ = job.reply_to.send(bytes);
                })
            {
                workers.push(handle);
            }
        }
        Self {
            tx: Some(tx),
            workers,
            state,
        }
    }

    /// Enqueues a service RPC onto the worker pool without blocking the connection reader thread.
    /// Returns `false` only if the client's outbound queue is already closed/full on an immediate rejection.
    pub fn submit(
        &self,
        id: String,
        method: String,
        params: Value,
        reply_to: SyncSender<Vec<u8>>,
    ) -> bool {
        let Some(tx) = self.tx.as_ref() else {
            return send_err(
                &reply_to,
                id,
                RpcError::new(ERR_SERVICE_BUSY, "daemon service pool is shutting down"),
            );
        };
        match tx.try_send(ServiceJob {
            id,
            method,
            params,
            reply_to: reply_to.clone(),
        }) {
            Ok(()) => true,
            Err(TrySendError::Full(job)) => send_err(
                &job.reply_to,
                job.id,
                RpcError::new(ERR_SERVICE_BUSY, "daemon service queue is full"),
            ),
            Err(TrySendError::Disconnected(job)) => send_err(
                &job.reply_to,
                job.id,
                RpcError::new(ERR_SERVICE_BUSY, "daemon service pool is unavailable"),
            ),
        }
    }

    pub fn stop_agent_bridge(&self) {
        self.state
            .agent_bridge
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .stop();
    }

    pub fn shutdown(&mut self) {
        self.tx.take();
        for handle in self.workers.drain(..) {
            let _ = handle.join();
        }
        let mut gw = self
            .state
            .gateway
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        gw.stop();
        drop(gw);
        self.state
            .agent_bridge
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .stop();
    }
}

impl Drop for ServicePool {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn send_err(reply_to: &SyncSender<Vec<u8>>, id: String, error: RpcError) -> bool {
    let mut bytes =
        serde_json::to_vec(&Envelope::err_res(id, error)).expect("serializing Envelope");
    bytes.push(b'\n');
    reply_to.try_send(bytes).is_ok()
}

fn ok_json<T: serde::Serialize>(id: &str, payload: &T) -> Envelope {
    Envelope::ok_res(
        id,
        serde_json::to_value(payload).unwrap_or_else(|_| json!({})),
    )
}

fn execute_service_job(state: &SharedServices, id: &str, method: &str, params: Value) -> Envelope {
    match method {
        METHOD_SERVICE_PING => {
            let payload = ServicePingResult {
                pong: true,
                services: ServiceCapabilities::current(),
            };
            ok_json(id, &payload)
        }
        METHOD_SEARCH_MESSAGES => {
            let parsed: SearchMessagesParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(ERR_INVALID_PARAMS, format!("invalid search params: {err}")),
                    );
                }
            };
            let mut idx = state
                .data
                .search
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let result = idx.search(&parsed);
            ok_json(id, &result)
        }
        METHOD_USAGE_SUMMARIZE => {
            let parsed: UsageSummarizeParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(ERR_INVALID_PARAMS, format!("invalid usage params: {err}")),
                    );
                }
            };
            let mut cache = state
                .data
                .usage
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let summary = cache.summarize(&parsed);
            Envelope::ok_res(id, summary)
        }
        METHOD_COST_BATCH => {
            let parsed: CostBatchParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(ERR_INVALID_PARAMS, format!("invalid cost params: {err}")),
                    );
                }
            };
            let default_now = parsed.now.unwrap_or_else(|| {
                std::time::SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0)
            });
            let results = parsed
                .items
                .iter()
                .map(|item| {
                    let usage_input = parse_usage_input(item.usage.as_ref(), None);
                    turn_cost(
                        &item.model,
                        item.reported_usd,
                        usage_input.as_ref(),
                        &parsed.live_prices,
                        item.now.unwrap_or(default_now),
                    )
                    .map(|r| CostBatchEntry {
                        usd: r.usd,
                        source: r.source,
                    })
                })
                .collect();
            ok_json(id, &CostBatchResult { results })
        }
        METHOD_CHATS_LIST => {
            let parsed: ChatsListParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid chats.list params: {err}"),
                        ),
                    );
                }
            };
            let mut store = state
                .data
                .chats
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let res = store.list(&parsed);
            ok_json(id, &res)
        }
        METHOD_CHATS_LOAD => {
            let parsed: ChatLoadParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid chats.load params: {err}"),
                        ),
                    );
                }
            };
            let store = state
                .data
                .chats
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            match store.load(&parsed.session_dir, &parsed.chat_id) {
                Ok(chat) => ok_json(id, &ChatLoadResult { chat }),
                Err(err) => Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err.to_string())),
            }
        }
        METHOD_CHATS_SAVE => {
            let parsed: ChatSaveParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid chats.save params: {err}"),
                        ),
                    );
                }
            };
            let mut store = state
                .data
                .chats
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            match store.save(&parsed.session_dir, &parsed.chat) {
                Ok(summary) => ok_json(
                    id,
                    &ChatSaveResult {
                        saved: true,
                        summary,
                    },
                ),
                Err(err) => Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err.to_string())),
            }
        }
        METHOD_CHATS_DELETE => {
            let parsed: ChatDeleteParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid chats.delete params: {err}"),
                        ),
                    );
                }
            };
            let mut store = state
                .data
                .chats
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            match store.delete(&parsed.session_dir, &parsed.chat_id) {
                Ok(deleted) => ok_json(id, &ChatDeleteResult { deleted }),
                Err(err) => Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err.to_string())),
            }
        }
        METHOD_SCHEDULER_LIST => {
            let parsed: SchedulerListParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid scheduler.list params: {err}"),
                        ),
                    );
                }
            };
            match list_tasks(Path::new(&parsed.file)) {
                Ok(res) => ok_json(id, &res),
                Err(err) => Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err.to_string())),
            }
        }
        METHOD_SCHEDULER_UPSERT => {
            let parsed: SchedulerUpsertParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid scheduler.upsert params: {err}"),
                        ),
                    );
                }
            };
            match upsert_task(Path::new(&parsed.file), parsed.task) {
                Ok(res) => ok_json(id, &res),
                Err(err) => Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err.to_string())),
            }
        }
        METHOD_SCHEDULER_REMOVE => {
            let parsed: SchedulerRemoveParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid scheduler.remove params: {err}"),
                        ),
                    );
                }
            };
            match remove_task(Path::new(&parsed.file), &parsed.id) {
                Ok(res) => ok_json(id, &res),
                Err(err) => Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err.to_string())),
            }
        }
        METHOD_SCHEDULER_EVALUATE => {
            let parsed: SchedulerEvaluateParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid scheduler.evaluate params: {err}"),
                        ),
                    );
                }
            };
            match evaluate_file(&parsed) {
                Ok(res) => ok_json(id, &res),
                Err(err) => Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err.to_string())),
            }
        }
        METHOD_GATEWAY_START => {
            let parsed: GatewayStartParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid gateway.start params: {err}"),
                        ),
                    );
                }
            };
            let mut gw = state
                .gateway
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            match gw.start(&parsed, Arc::clone(&state.data)) {
                Ok(status) => ok_json(id, &status),
                Err(err) => Envelope::err_res(id, RpcError::new(ERR_INVALID_PARAMS, err)),
            }
        }
        METHOD_GATEWAY_STATUS => {
            let gw = state
                .gateway
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            ok_json(id, &gw.status())
        }
        METHOD_GATEWAY_STOP => {
            let mut gw = state
                .gateway
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            ok_json(id, &gw.stop())
        }
        METHOD_AGENT_BRIDGE_START => {
            let parsed: AgentBridgeStartParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid agentBridge.start params: {err}"),
                        ),
                    );
                }
            };
            let mut bridge = state
                .agent_bridge
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            match bridge.start(&parsed, Arc::clone(&state.data)) {
                Ok(status) => ok_json(id, &status),
                Err(err) => Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err)),
            }
        }
        METHOD_AGENT_BRIDGE_STATUS => {
            let bridge = state
                .agent_bridge
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            ok_json(id, &bridge.status())
        }
        METHOD_AGENT_BRIDGE_STOP => {
            let mut bridge = state
                .agent_bridge
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            ok_json(id, &bridge.stop())
        }
        METHOD_DOTS_PREVIEW_BATCH => match crate::dots_batch::preview_batch(&params) {
            Ok(val) => Envelope::ok_res(id, val),
            Err(err) => Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err)),
        },
        METHOD_DOTS_DISPATCH_BATCH => match crate::dots_batch::dispatch_batch(&params) {
            Ok(val) => Envelope::ok_res(id, val),
            Err(err) => Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err)),
        },
        METHOD_DOTS_GITHUB_PREVIEW => match crate::dots_github::preview(&params) {
            Ok(val) => Envelope::ok_res(id, val),
            Err(err) => Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err)),
        },
        METHOD_DOTS_GITHUB_REVIEW => match crate::dots_github::review(&params) {
            Ok(val) => Envelope::ok_res(id, val),
            Err(err) => Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err)),
        },
        METHOD_DOTS_GITHUB_STAGE => match crate::dots_github::stage(&params) {
            Ok(val) => Envelope::ok_res(id, val),
            Err(err) => Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err)),
        },
        METHOD_DOTS_LAND_TASK => {
            let session_dir = params
                .get("sessionDir")
                .and_then(Value::as_str)
                .unwrap_or("");
            let contact_id = params
                .get("contactId")
                .and_then(Value::as_str)
                .unwrap_or("");
            let task_id = params.get("taskId").and_then(Value::as_str).unwrap_or("");
            let action = if params["applyReview"] == true {
                crate::dots_batch::apply_review
            } else {
                crate::dots_batch::land_task
            };
            match action(Path::new(session_dir), contact_id, task_id) {
                Ok(val) => Envelope::ok_res(id, val),
                Err(err) => Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err)),
            }
        }
        METHOD_ROUTINE_REDUCE => {
            let parsed: RoutineReduceParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid routine.reduce params: {err}"),
                        ),
                    );
                }
            };
            let run: RoutineRun = match serde_json::from_value(parsed.state) {
                Ok(r) => r,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid routine.reduce state: {err}"),
                        ),
                    );
                }
            };
            let event: RoutineEvent = match serde_json::from_value(parsed.event) {
                Ok(e) => e,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid routine.reduce event: {err}"),
                        ),
                    );
                }
            };
            let transition = reduce_routine(&run, event);
            let next_state = serde_json::to_value(&transition.state).unwrap_or(Value::Null);
            let effects = transition
                .effects
                .iter()
                .map(|eff| serde_json::to_value(eff).unwrap_or(Value::Null))
                .collect();
            ok_json(
                id,
                &RoutineReduceResult {
                    state: next_state,
                    effects,
                },
            )
        }
        METHOD_PROJECTS_LIST => {
            let parsed: ProjectsListParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid projects.list params: {err}"),
                        ),
                    );
                }
            };
            match load_projects(Path::new(&parsed.file)) {
                Ok(res) => ok_json(id, &res),
                Err(err) if err.kind() == std::io::ErrorKind::InvalidInput => {
                    Envelope::err_res(id, RpcError::new(ERR_INVALID_PARAMS, err.to_string()))
                }
                Err(err) => Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err.to_string())),
            }
        }
        METHOD_PROJECTS_SAVE => {
            let parsed: ProjectsSaveParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid projects.save params: {err}"),
                        ),
                    );
                }
            };
            match save_projects(Path::new(&parsed.file), &parsed.projects) {
                Ok(res) => ok_json(id, &res),
                Err(err) if err.kind() == std::io::ErrorKind::InvalidInput => {
                    Envelope::err_res(id, RpcError::new(ERR_INVALID_PARAMS, err.to_string()))
                }
                Err(err) => Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err.to_string())),
            }
        }
        METHOD_WORKSPACE_FINGERPRINT => {
            let parsed: WorkspaceFingerprintParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid workspace.fingerprint params: {err}"),
                        ),
                    );
                }
            };
            let fp = fingerprint_workspace(Path::new(&parsed.root));
            ok_json(id, &fp)
        }
        METHOD_SCAFFOLDING_AUDIT => {
            let parsed: ScaffoldingAuditParams = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid scaffolding.audit params: {err}"),
                        ),
                    );
                }
            };
            let rules = if let Some(ref path) = parsed.rules_file {
                match load_rules_file(Path::new(path)) {
                    Ok(r) => r,
                    Err(err) => {
                        return Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err));
                    }
                }
            } else if !parsed.rules.is_empty() {
                match parse_rules_value(&Value::Array(parsed.rules)) {
                    Ok(r) => r,
                    Err(err) => {
                        return Envelope::err_res(id, RpcError::new(ERR_INVALID_PARAMS, err));
                    }
                }
            } else {
                Vec::new()
            };
            let events = if let Some(ref path) = parsed.events_file {
                match load_events_file(Path::new(path)) {
                    Ok(e) => e,
                    Err(err) => {
                        return Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err));
                    }
                }
            } else if !parsed.events.is_empty() {
                let mut out = Vec::with_capacity(parsed.events.len());
                for (idx, raw) in parsed.events.into_iter().enumerate() {
                    match serde_json::from_value::<TelemetryEvent>(raw) {
                        Ok(ev) => out.push(ev),
                        Err(err) => {
                            return Envelope::err_res(
                                id,
                                RpcError::new(
                                    ERR_INVALID_PARAMS,
                                    format!("invalid scaffolding event at index {idx}: {err}"),
                                ),
                            );
                        }
                    }
                }
                out
            } else {
                Vec::new()
            };
            let now_ym = parsed.now_ym.unwrap_or_else(current_utc_ym);
            let report = audit_scaffolding(&rules, &events, &now_ym);
            ok_json(id, &report)
        }
        METHOD_EXTERNAL_SESSIONS_SCAN => {
            let parsed: ExternalScanRequest = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid external_sessions.scan params: {err}"),
                        ),
                    );
                }
            };
            let result = scan_external_sessions(&parsed);
            ok_json(id, &result)
        }
        METHOD_EXTERNAL_SESSIONS_IMPORT => {
            let parsed: ExternalImportRequest = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid external_sessions.import params: {err}"),
                        ),
                    );
                }
            };
            match import_external_session(&parsed) {
                Ok(res) => ok_json(id, &res),
                Err(err) => Envelope::err_res(id, RpcError::new(ERR_SERVICE_IO, err)),
            }
        }
        _ => Envelope::err_res(id, RpcError::method_not_implemented(method)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn workspace_fingerprint_rpc_classifies_temp_dir() {
        let dir = std::env::temp_dir().join(format!("clankerd-svc-wf-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("Cargo.toml"), b"[package]\nname = \"x\"\n").unwrap();
        fs::write(dir.join("main.rs"), b"fn main() {}").unwrap();

        let state = SharedServices::default();
        let env = execute_service_job(
            &state,
            "req-wf-1",
            METHOD_WORKSPACE_FINGERPRINT,
            json!({ "root": dir.to_string_lossy() }),
        );
        let result = match env {
            Envelope::Res { ok, result, .. } => {
                assert!(ok);
                result.expect("result payload")
            }
            other => panic!("unexpected envelope: {other:?}"),
        };
        assert_eq!(result["domain"], "software");
        assert!(result["scanned_files"].as_u64().unwrap_or(0) >= 2);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn scaffolding_audit_rpc_evaluates_inline_payload() {
        let state = SharedServices::default();
        let rules = json!([
            {
                "id": "demo-rule",
                "tier": "inline",
                "domains": ["*"],
                "minBand": "T1",
                "maxBand": "T2",
                "trigger": "always",
                "tokenCost": 50,
                "text": "Demo cue",
                "fallbackAboveMax": "pointer_only",
                "introducedIn": "2026-01",
                "reviewAfterMonths": 6,
                "holdoutRate": 0.15,
                "sunsetWhen": { "naturalAdoptionRate": 0.80, "minSampleTurns": 20 }
            }
        ]);
        let env = execute_service_job(
            &state,
            "req-audit-1",
            METHOD_SCAFFOLDING_AUDIT,
            json!({
                "rules": rules,
                "events": [],
                "nowYm": "2026-08"
            }),
        );
        let result = match env {
            Envelope::Res { ok, result, .. } => {
                assert!(ok);
                result.expect("result payload")
            }
            other => panic!("unexpected envelope: {other:?}"),
        };
        assert_eq!(result["total_rules"], 1);
        assert_eq!(result["rows"][0]["verdict"], "EXPIRED_UNMEASURED");
    }

    #[test]
    fn external_sessions_scan_and_import_rpcs_work() {
        let dir = std::env::temp_dir().join(format!("clankerd-svc-ext-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let claude_dir = dir.join(".claude").join("projects").join("-tmp-demo");
        fs::create_dir_all(&claude_dir).unwrap();
        let file = claude_dir.join("sess-1.jsonl");
        let lines = [
            json!({
                "type": "user",
                "sessionId": "sess-1",
                "cwd": "/tmp/demo",
                "gitBranch": "main",
                "timestamp": "2026-04-01T10:00:00Z",
                "message": { "role": "user", "content": "Inspect build" }
            })
            .to_string(),
            json!({
                "type": "assistant",
                "sessionId": "sess-1",
                "timestamp": "2026-04-01T10:00:02Z",
                "message": {
                    "role": "assistant",
                    "model": "claude-opus-4-6",
                    "content": [{ "type": "text", "text": "Build looks clean." }]
                }
            })
            .to_string(),
        ]
        .join("\n")
            + "\n";
        fs::write(&file, lines).unwrap();

        let state = SharedServices::default();
        let scan_env = execute_service_job(
            &state,
            "req-ext-scan",
            METHOD_EXTERNAL_SESSIONS_SCAN,
            json!({
                "homeDir": dir.to_string_lossy(),
                "cwd": "/tmp/demo",
                "includeAllFolders": false
            }),
        );
        let scan_res = match scan_env {
            Envelope::Res { ok, result, .. } => {
                assert!(ok);
                result.expect("scan result")
            }
            other => panic!("unexpected envelope: {other:?}"),
        };
        assert_eq!(scan_res["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(scan_res["sessions"][0]["sessionId"], "sess-1");

        let import_env = execute_service_job(
            &state,
            "req-ext-import",
            METHOD_EXTERNAL_SESSIONS_IMPORT,
            json!({
                "agent": "claude",
                "sessionId": "sess-1",
                "path": file.to_string_lossy()
            }),
        );
        let import_res = match import_env {
            Envelope::Res { ok, result, .. } => {
                assert!(ok);
                result.expect("import result")
            }
            other => panic!("unexpected envelope: {other:?}"),
        };
        assert_eq!(import_res["messages"].as_array().unwrap().len(), 2);
        assert_eq!(import_res["messages"][1]["text"], "Build looks clean.");
        let _ = fs::remove_dir_all(&dir);
    }
}
