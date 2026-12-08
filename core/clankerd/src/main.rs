use std::process::ExitCode;

use clankerd::auth::take_token_from_env;
use clankerd::config::{parse_args_with_shared_env, take_shared_from_env, Action, USAGE};
use clankerd::{transport, AUTH_METHOD};

fn main() -> ExitCode {
    // Take daemon-only env vars before any thread or child exists.
    let env_token = match take_token_from_env() {
        Ok(token) => token,
        Err(err) => {
            eprintln!("clankerd: CLANKERD_TOKEN: {err}");
            return ExitCode::from(2);
        }
    };
    let env_shared = take_shared_from_env();

    let mut config = match parse_args_with_shared_env(std::env::args().skip(1), env_shared) {
        Ok(Action::Run(config)) => config,
        Ok(Action::Version) => {
            println!(
                "{}",
                serde_json::json!({
                    "name": "clankerd",
                    "version": env!("CARGO_PKG_VERSION"),
                    "protocolVersion": clanker_protocol::PROTOCOL_VERSION,
                    "transport": transport::TRANSPORT,
                    "authMethod": AUTH_METHOD,
                })
            );
            return ExitCode::SUCCESS;
        }
        Ok(Action::Help) => {
            println!("{USAGE}");
            return ExitCode::SUCCESS;
        }
        Err(err) => {
            eprintln!("clankerd: {err}\n\n{USAGE}");
            return ExitCode::from(2);
        }
    };
    config.token = env_token;

    match clankerd::run(&config, &mut std::io::stdout()) {
        Ok(_) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("clankerd: {err}");
            ExitCode::FAILURE
        }
    }
}
