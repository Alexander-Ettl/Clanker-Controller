//! Native GPUI desktop shell (`--features gpui-ui`).
//!
//! Renders Clanker Controller's Ink & Paper aesthetic on top of `DesktopAppState`
//! and `clanker-client`, keeping all core protocol/state/preview logic decoupled
//! from GPUI types.

#![cfg(feature = "gpui-ui")]

use gpui::{
    div, prelude::*, px, rgb, App, Application, Context, Window, WindowBounds, WindowOptions,
};

use crate::state::{DesktopAppState, MessageRole, ThemeMode};

pub struct ClankerWindow {
    state: DesktopAppState,
}

impl ClankerWindow {
    pub fn new(state: DesktopAppState) -> Self {
        Self { state }
    }
}

impl Render for ClankerWindow {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        let (bg, surface, border, ink, muted, accent) = match self.state.theme {
            ThemeMode::Ink => (
                rgb(0x0f1014),
                rgb(0x161822),
                rgb(0x272a36),
                rgb(0xecebe7),
                rgb(0x9c9b94),
                rgb(0xffa66b),
            ),
            ThemeMode::Paper => (
                rgb(0xf4f2ec),
                rgb(0xfbfaf7),
                rgb(0xdcd8ce),
                rgb(0x16161a),
                rgb(0x5f5e5a),
                rgb(0xc4552a),
            ),
        };

        let active = self.state.active_chat();
        let title = active
            .map(|c| c.title.clone())
            .unwrap_or_else(|| "Clanker Controller".to_owned());
        let daemon_badge = if self.state.daemon_connected {
            "clankerd · connected"
        } else {
            "clankerd · standby"
        };

        div()
            .flex()
            .size_full()
            .bg(bg)
            .text_color(ink)
            // Sidebar
            .child(
                div()
                    .flex()
                    .flex_col()
                    .w(px(248.0))
                    .h_full()
                    .p(px(14.0))
                    .gap(px(10.0))
                    .bg(surface)
                    .border_r_1()
                    .border_color(border)
                    .child(
                        div()
                            .text_sm()
                            .font_weight(gpui::FontWeight::BOLD)
                            .child("Clanker Controller"),
                    )
                    .child(div().text_xs().text_color(muted).child(daemon_badge))
                    .children(self.state.chats.values().map(|chat| {
                        let selected = chat.id == self.state.active_chat_id;
                        div()
                            .px(px(10.0))
                            .py(px(8.0))
                            .rounded(px(8.0))
                            .border_1()
                            .border_color(if selected { accent } else { border })
                            .text_xs()
                            .child(chat.title.clone())
                    })),
            )
            // Main chat column
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .h_full()
                    .p(px(20.0))
                    .gap(px(12.0))
                    .child(
                        div()
                            .flex()
                            .justify_between()
                            .items_center()
                            .pb(px(10.0))
                            .border_b_1()
                            .border_color(border)
                            .child(
                                div()
                                    .text_base()
                                    .font_weight(gpui::FontWeight::SEMIBOLD)
                                    .child(title),
                            )
                            .child(
                                div()
                                    .text_xs()
                                    .text_color(muted)
                                    .child("GPUI Native · Hybrid 3D"),
                            ),
                    )
                    .child(div().flex().flex_col().flex_1().gap(px(10.0)).children(
                        active.into_iter().flat_map(|c| c.items.iter()).map(|item| {
                            let label = match &item.role {
                                MessageRole::User => "You".to_owned(),
                                MessageRole::Assistant => "Assistant".to_owned(),
                                MessageRole::Thought => "Thought".to_owned(),
                                MessageRole::Tool { name, .. } => format!("Tool · {name}"),
                                MessageRole::Notice => "Notice".to_owned(),
                            };
                            div()
                                .p(px(12.0))
                                .rounded(px(12.0))
                                .bg(surface)
                                .border_1()
                                .border_color(border)
                                .child(div().text_xs().text_color(muted).child(label))
                                .child(div().text_sm().child(item.text.clone()))
                        }),
                    ))
                    // Dynamic Island composer dock placeholder
                    .child(
                        div()
                            .px(px(14.0))
                            .py(px(12.0))
                            .rounded(px(16.0))
                            .bg(surface)
                            .border_1()
                            .border_color(border)
                            .text_xs()
                            .text_color(muted)
                            .child("Ask Claude, Codex, Gemini, or Copilot…  (clankerd IPC ready)"),
                    ),
            )
    }
}

pub fn launch_gpui(state: DesktopAppState) {
    Application::new().run(move |cx: &mut App| {
        let bounds = WindowBounds::windowed(gpui::Bounds::centered(
            None,
            gpui::size(px(1120.0), px(740.0)),
            cx,
        ));
        cx.open_window(
            WindowOptions {
                window_bounds: Some(bounds),
                ..Default::default()
            },
            |_window, cx| cx.new(|_cx| ClankerWindow::new(state.clone())),
        )
        .expect("open Clanker Desktop window");
    });
}
