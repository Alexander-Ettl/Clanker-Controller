use clanker_stream::claude::ClaudeDriver;
use clanker_stream::codex::CodexDriver;
use clanker_stream::common::diff::{cap_diff, edit_diff, edit_diff_strings, relative_to_cwd};
use clanker_stream::common::text::{
    agy_limit, is_limit_notice, launch_failure, strip_vt, DeltaGroup, ProviderTextState,
};
use clanker_stream::common::tools::{
    agy_questions, clean_emoji, external_result_url, extract_result_text, gemini_tool_target,
    is_agy_edit_tool, is_reaction_tool, steps_checklist, steps_label, tool_target,
};
use clanker_stream::common::usage::{
    context_growth_of, context_tokens_of, context_window_of, token_counts_of, TokenAccumulator,
};
use clanker_stream::copilot::CopilotDriver;
use clanker_stream::gemini::GeminiDriver;
use clanker_stream::grok::GrokDriver;
use clanker_stream::ProviderDriver;
use serde_json::json;

#[test]
fn provider_driver_trait_is_object_safe_for_all_five_cli_drivers() {
    let drivers: Vec<Box<dyn ProviderDriver>> = vec![
        Box::new(ClaudeDriver),
        Box::new(CopilotDriver),
        Box::new(CodexDriver),
        Box::new(GeminiDriver),
        Box::new(GrokDriver),
    ];
    let ids: Vec<&str> = drivers.iter().map(|d| d.id()).collect();
    assert_eq!(ids, vec!["claude", "copilot", "codex", "gemini", "grok"]);
}

#[test]
fn diff_and_relative_path_helpers_match_stream_engine_js() {
    assert_eq!(
        edit_diff(Some(&json!({
            "TargetContent": "keep\nold\nend",
            "ReplacementContent": "keep\nnew\nend"
        }))),
        " keep\n-old\n+new\n end"
    );
    assert_eq!(
        edit_diff(Some(&json!({
            "edits": [{ "old_string": "a", "new_string": "b" }]
        }))),
        "-a\n+b"
    );
    assert_eq!(edit_diff_strings(Some("same"), Some("same")), "");
    let long: Vec<String> = (0..305).map(|i| format!("+line-{i}")).collect();
    let capped = cap_diff(&long);
    assert!(capped.ends_with(" … 5 more lines"));

    assert_eq!(
        relative_to_cwd("/home/user/workspace/src/app.js", "/home/user/workspace"),
        "src/app.js"
    );
    assert_eq!(
        relative_to_cwd(r"C:\Dev\Repo\probe.txt", r"C:\Dev\Repo"),
        "probe.txt"
    );
    assert_eq!(
        relative_to_cwd("/home/user/workspace/a.js", "/"),
        "/home/user/workspace/a.js"
    );
}

#[test]
fn tool_targets_plan_checklists_and_reactions_match_js() {
    assert_eq!(
        tool_target(Some(
            &json!({ "pattern": "foo", "path": "src", "glob": "*.js" })
        )),
        "\"foo\" in src (*.js)"
    );
    assert_eq!(
        gemini_tool_target("run_command", Some(&json!({ "CommandLine": "npm test" }))),
        "npm test"
    );
    assert_eq!(
        gemini_tool_target("read_file", Some(&json!({ "paths": ["a.js", "b.js"] }))),
        "a.js, b.js"
    );
    assert_eq!(
        gemini_tool_target("read_file", Some(&json!({ "content": "C:\\not-a-path" }))),
        ""
    );
    assert!(is_agy_edit_tool("replace_file_content"));
    assert!(!is_agy_edit_tool("read_file"));
    assert!(is_reaction_tool("mcp__clanker__react"));
    assert_eq!(clean_emoji(Some(&json!("👍"))), "👍");
    assert_eq!(clean_emoji(Some(&json!("👍🏽"))), "👍🏽");
    assert_eq!(clean_emoji(Some(&json!("🇩🇪"))), "🇩🇪");
    assert_eq!(clean_emoji(Some(&json!("👍🎉"))), "");
    assert_eq!(clean_emoji(Some(&json!("👍ok"))), "");
    assert_eq!(clean_emoji(Some(&json!(":thumbsup:"))), "");
    assert_eq!(
        external_result_url("https://example.com/docs"),
        "https://example.com/docs"
    );
    assert_eq!(external_result_url("https://user:pass@example.com/"), "");

    let steps = json!([
        { "step": "Run unit tests", "status": "completed" },
        { "step": "Report results", "status": "in_progress" }
    ]);
    assert_eq!(steps_label(Some(&steps)), "Report results (2/2)");
    let all_done = json!([
        { "step": "Run unit tests", "status": "completed" },
        { "step": "Report results", "status": "completed" }
    ]);
    assert_eq!(steps_label(Some(&all_done)), "All 2 to-dos done");
    assert_eq!(
        steps_checklist(Some(&steps)),
        "✓ Run unit tests\n▸ Report results"
    );
    assert_eq!(
        extract_result_text(Some(&json!([{ "type": "text", "text": "hello" }]))),
        "hello"
    );

    let qs = agy_questions(Some(&json!([
        { "question": "Pick one", "is_multi_select": true, "options": ["A", { "label": "B", "description": "beta" }] }
    ])));
    assert_eq!(qs.len(), 1);
    assert_eq!(qs[0].multi_select, Some(true));
    assert_eq!(qs[0].options.as_ref().unwrap().len(), 2);
}

#[test]
fn text_vt_strip_limit_notice_and_usage_helpers_match_js() {
    assert_eq!(strip_vt("\x1b[32mPASS\x1b[0m ok"), "PASS ok");
    assert_eq!(
        launch_failure("Error: Cannot find module 'foo'\n    at Object.<anonymous> (index.js:1:1)"),
        "Cannot find module 'foo'"
    );
    assert_eq!(launch_failure("ordinary error output"), "");
    assert!(is_limit_notice(
        "Partial reply.\nYou've hit your 5-hour limit · resets 11:40am"
    ));
    assert!(is_limit_notice(
        "Codex error: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 6:13 PM."
    ));
    assert!(!is_limit_notice("We discussed rate limits in detail."));
    assert_eq!(
        clanker_stream::common::text::parse_limit_reset(
            "Codex error: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 6:13 PM."
        ),
        Some(clanker_stream::common::text::LimitReset::WallClock {
            month: None,
            day: None,
            hour: 18,
            minute: 13,
            utc: false,
        })
    );
    assert_eq!(
        clanker_stream::common::text::parse_limit_reset("try again at 1:57 AM."),
        Some(clanker_stream::common::text::LimitReset::WallClock {
            month: None,
            day: None,
            hour: 1,
            minute: 57,
            utc: false,
        })
    );
    assert_eq!(
        clanker_stream::common::text::parse_limit_reset(
            "You've hit your weekly limit · resets Jan 2 at 3:15pm (UTC)"
        ),
        Some(clanker_stream::common::text::LimitReset::WallClock {
            month: Some(1),
            day: Some(2),
            hour: 15,
            minute: 15,
            utc: true,
        })
    );
    assert_eq!(
        clanker_stream::common::text::parse_limit_reset(
            "Individual quota reached. Resets in 4h43m1s."
        ),
        Some(clanker_stream::common::text::LimitReset::InMs(
            (4 * 3600 + 43 * 60 + 1) * 1000
        ))
    );
    assert_eq!(
        clanker_stream::common::text::parse_limit_reset("Quota resets 5 times"),
        None
    );
    assert_eq!(
        agy_limit("E0401 errorreport.go:1] Individual quota reached. Resets in 10m."),
        Some("RESOURCE_EXHAUSTED: Individual quota reached. Resets in 10m.".into())
    );

    let mut text_state = ProviderTextState::default();
    assert_eq!(
        text_state.format_delta("First.", DeltaGroup::Block),
        "First."
    );
    assert_eq!(
        text_state.format_delta("Second.", DeltaGroup::Block),
        "\n\nSecond."
    );
    assert_eq!(text_state.format_delta("a", DeltaGroup::Stream), "\n\na");
    assert_eq!(text_state.format_delta("b", DeltaGroup::Stream), "b");

    // Usage helpers
    assert_eq!(
        context_tokens_of(&json!({
            "type": "assistant",
            "message": { "usage": { "input_tokens": 100, "cache_read_input_tokens": 200, "output_tokens": 10 } }
        })),
        310
    );
    assert_eq!(
        context_window_of(&json!({
            "type": "result",
            "modelUsage": { "claude-sonnet": { "contextWindow": 200000, "inputTokens": 500, "outputTokens": 50 } }
        })),
        200_000
    );
    assert_eq!(
        context_growth_of(&json!({
            "event": "result",
            "result": { "usage": { "input_tokens": 34009, "cache_read_tokens": 92633, "output_tokens": 5026 } }
        })),
        39_035
    );

    let mut acc = TokenAccumulator::default();
    let c1 = token_counts_of(&json!({
        "type": "assistant",
        "message": { "id": "m1", "usage": { "input_tokens": 100, "cache_read_input_tokens": 50, "cache_creation_input_tokens": 0, "output_tokens": 10 } }
    }))
    .unwrap();
    assert_eq!(acc.apply(c1.clone()), Some((150, 10, 160)));
    // Duplicate message ID is deduplicated.
    assert_eq!(acc.apply(c1), None);
}
