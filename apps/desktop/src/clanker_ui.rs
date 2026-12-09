//! Native Rust `clanker-ui` block engine (`GENUI-01` Phase 3).
//!
//! Mirrors `extensions/chat/media/clanker-ui-blocks.js` with zero dynamic code execution,
//! strict 64 KiB UTF-8 byte cap, JSON depth cap, partial streaming JSON healing,
//! bounded recursive-descent math evaluation, per-item error recovery, and support
//! for all 7 block types (`chart`, `plot`, `calc`, `metric`, `compare`, `map`, `group`).

use std::collections::BTreeMap;

use serde_json::Value;

pub const MAX_JSON_BYTES: usize = 64 * 1024;
pub const MAX_JSON_DEPTH: usize = 32;
pub const MAX_EXPR_CHARS: usize = 320;
pub const MAX_EXPR_TOKENS: usize = 128;
pub const MAX_EXPR_DEPTH: usize = 24;
pub const MAX_GROUP_ITEMS: usize = 6;
pub const MAX_ACTIONS: usize = 4;
pub const MAX_ACTION_PROMPT: usize = 1200;
pub const MAX_STATE_KEYS: usize = 16;

pub const SUPPORTED_TYPES: &[&str] =
    &["calc", "chart", "compare", "group", "map", "metric", "plot"];

const FORBIDDEN_IDENTS: &[&str] = &[
    "__proto__",
    "constructor",
    "prototype",
    "window",
    "globalThis",
    "Function",
    "eval",
];

pub fn is_supported_type(ty: &str) -> bool {
    SUPPORTED_TYPES.contains(&ty)
}

fn is_forbidden_ident(name: &str) -> bool {
    FORBIDDEN_IDENTS.contains(&name)
}

fn sanitize_ident(raw: &str) -> String {
    let clean: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .collect();
    if clean.is_empty() || clean.as_bytes()[0].is_ascii_digit() || is_forbidden_ident(&clean) {
        return String::new();
    }
    clean
}

fn clamp_num(val: Option<&Value>, lo: f64, hi: f64, fallback: f64) -> f64 {
    let Some(n) = finite_value(val) else {
        return fallback;
    };
    n.clamp(lo, hi)
}

fn finite_value(val: Option<&Value>) -> Option<f64> {
    match val? {
        Value::Number(n) => n.as_f64().filter(|x| x.is_finite()),
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return None;
            }
            trimmed.parse::<f64>().ok().filter(|x| x.is_finite())
        }
        _ => None,
    }
}

pub fn format_number(val: f64, decimals: Option<usize>, prefix: &str, unit: &str) -> String {
    if !val.is_finite() {
        return "—".to_owned();
    }
    let formatted = if let Some(d) = decimals {
        format!("{val:.d$}")
    } else if (val - val.round()).abs() < 1e-9 && val.abs() < 1e12 {
        format!("{}", val.round() as i64)
    } else {
        let s = format!("{val:.2}");
        s.trim_end_matches('0').trim_end_matches('.').to_owned()
    };
    format!("{prefix}{formatted}{unit}")
}

// ---------- Safe recursive-descent math evaluator ----------

#[derive(Debug, Clone, PartialEq)]
enum MathTok {
    Num(f64),
    Id(String),
    Op(char),
    LParen,
    RParen,
    Comma,
}

fn tokenize_math(raw: &str) -> Result<Vec<MathTok>, String> {
    let src = raw.trim();
    if src.is_empty() || src.len() > MAX_EXPR_CHARS {
        return Err("Math expression empty or too long.".to_owned());
    }
    let bytes = src.as_bytes();
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let ch = bytes[i] as char;
        if ch.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if tokens.len() >= MAX_EXPR_TOKENS {
            return Err("Math expression has too many tokens.".to_owned());
        }
        if ch.is_ascii_digit()
            || (ch == '.' && i + 1 < bytes.len() && bytes[i + 1].is_ascii_digit())
        {
            let mut j = i;
            while j < bytes.len() && (bytes[j].is_ascii_digit() || bytes[j] == b'.') {
                j += 1;
            }
            if j < bytes.len() && (bytes[j] == b'e' || bytes[j] == b'E') {
                let mut k = j + 1;
                if k < bytes.len() && (bytes[k] == b'+' || bytes[k] == b'-') {
                    k += 1;
                }
                if k < bytes.len() && bytes[k].is_ascii_digit() {
                    while k < bytes.len() && bytes[k].is_ascii_digit() {
                        k += 1;
                    }
                    j = k;
                }
            }
            let num: f64 = src[i..j]
                .parse()
                .map_err(|_| "Invalid numeric literal.".to_owned())?;
            if !num.is_finite() {
                return Err("Invalid numeric literal.".to_owned());
            }
            tokens.push(MathTok::Num(num));
            i = j;
            continue;
        }
        if ch.is_ascii_alphabetic() || ch == '_' {
            let mut j = i + 1;
            while j < bytes.len() && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
                j += 1;
            }
            let name = &src[i..j];
            if is_forbidden_ident(name) {
                return Err(format!("Forbidden identifier: {name}"));
            }
            tokens.push(MathTok::Id(name.to_owned()));
            i = j;
            continue;
        }
        if ch == '*' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            tokens.push(MathTok::Op('^'));
            i += 2;
            continue;
        }
        match ch {
            '(' => tokens.push(MathTok::LParen),
            ')' => tokens.push(MathTok::RParen),
            ',' => tokens.push(MathTok::Comma),
            '+' | '-' | '*' | '/' | '%' | '^' => tokens.push(MathTok::Op(ch)),
            _ => return Err(format!("Unexpected character \"{ch}\" in math expression.")),
        }
        i += 1;
    }
    Ok(tokens)
}

#[derive(Debug, Clone)]
pub enum MathExpr {
    Num(f64),
    Var(String),
    Neg(Box<MathExpr>),
    Bin(char, Box<MathExpr>, Box<MathExpr>),
    Call(String, Vec<MathExpr>),
}

impl MathExpr {
    pub fn compile(expr: &str) -> Result<Self, String> {
        let tokens = tokenize_math(expr)?;
        let mut pos = 0usize;
        let node = parse_expr(&tokens, &mut pos, 0)?;
        if pos < tokens.len() {
            return Err("Unexpected trailing token in math expression.".to_owned());
        }
        Ok(node)
    }

    pub fn eval(&self, vars: &BTreeMap<String, f64>) -> f64 {
        match self {
            MathExpr::Num(n) => *n,
            MathExpr::Var(name) => {
                if let Some(v) = vars.get(name) {
                    if v.is_finite() {
                        *v
                    } else {
                        f64::NAN
                    }
                } else {
                    match name.as_str() {
                        "pi" | "PI" => std::f64::consts::PI,
                        "e" | "E" => std::f64::consts::E,
                        "tau" | "TAU" => std::f64::consts::TAU,
                        _ => f64::NAN,
                    }
                }
            }
            MathExpr::Neg(inner) => -inner.eval(vars),
            MathExpr::Bin(op, l, r) => {
                let lv = l.eval(vars);
                let rv = r.eval(vars);
                match op {
                    '+' => lv + rv,
                    '-' => lv - rv,
                    '*' => lv * rv,
                    '/' => lv / rv,
                    '%' => lv % rv,
                    '^' => lv.powf(rv),
                    _ => f64::NAN,
                }
            }
            MathExpr::Call(name, args) => {
                let xs: Vec<f64> = args.iter().map(|a| a.eval(vars)).collect();
                eval_math_func(name, &xs)
            }
        }
    }
}

fn is_supported_math_func(name: &str) -> bool {
    matches!(
        name,
        "sin"
            | "cos"
            | "tan"
            | "asin"
            | "acos"
            | "atan"
            | "atan2"
            | "sinh"
            | "cosh"
            | "tanh"
            | "sqrt"
            | "cbrt"
            | "abs"
            | "ln"
            | "log"
            | "log10"
            | "log2"
            | "exp"
            | "floor"
            | "ceil"
            | "round"
            | "trunc"
            | "sign"
            | "pow"
            | "min"
            | "max"
            | "clamp"
    )
}

fn eval_math_func(name: &str, xs: &[f64]) -> f64 {
    let a = xs.first().copied().unwrap_or(f64::NAN);
    let b = xs.get(1).copied().unwrap_or(f64::NAN);
    let c = xs.get(2).copied().unwrap_or(f64::NAN);
    match name {
        "sin" => a.sin(),
        "cos" => a.cos(),
        "tan" => a.tan(),
        "asin" => a.asin(),
        "acos" => a.acos(),
        "atan" => a.atan(),
        "atan2" => a.atan2(b),
        "sinh" => a.sinh(),
        "cosh" => a.cosh(),
        "tanh" => a.tanh(),
        "sqrt" => a.sqrt(),
        "cbrt" => a.cbrt(),
        "abs" => a.abs(),
        "ln" => a.ln(),
        "log" => {
            if xs.len() >= 2 {
                a.ln() / b.ln()
            } else {
                a.ln()
            }
        }
        "log10" => a.log10(),
        "log2" => a.log2(),
        "exp" => a.exp(),
        "floor" => a.floor(),
        "ceil" => a.ceil(),
        "round" => a.round(),
        "trunc" => a.trunc(),
        "sign" => {
            if a.is_nan() {
                f64::NAN
            } else if a == 0.0 {
                0.0
            } else {
                a.signum()
            }
        }
        "pow" => a.powf(b),
        "min" => {
            if xs.is_empty() {
                f64::NAN
            } else {
                xs.iter().copied().fold(f64::INFINITY, f64::min)
            }
        }
        "max" => {
            if xs.is_empty() {
                f64::NAN
            } else {
                xs.iter().copied().fold(f64::NEG_INFINITY, f64::max)
            }
        }
        "clamp" => a.clamp(b.min(c), b.max(c)),
        _ => f64::NAN,
    }
}

fn parse_expr(tokens: &[MathTok], pos: &mut usize, depth: usize) -> Result<MathExpr, String> {
    if depth > MAX_EXPR_DEPTH {
        return Err("Math expression nesting limit exceeded.".to_owned());
    }
    let mut left = parse_term(tokens, pos, depth + 1)?;
    while let Some(MathTok::Op(op @ ('+' | '-'))) = tokens.get(*pos) {
        let op = *op;
        *pos += 1;
        let right = parse_term(tokens, pos, depth + 1)?;
        left = MathExpr::Bin(op, Box::new(left), Box::new(right));
    }
    Ok(left)
}

fn parse_term(tokens: &[MathTok], pos: &mut usize, depth: usize) -> Result<MathExpr, String> {
    if depth > MAX_EXPR_DEPTH {
        return Err("Math expression nesting limit exceeded.".to_owned());
    }
    let mut left = parse_unary(tokens, pos, depth + 1)?;
    loop {
        match tokens.get(*pos) {
            Some(MathTok::Op(op @ ('*' | '/' | '%'))) => {
                let op = *op;
                *pos += 1;
                let right = parse_unary(tokens, pos, depth + 1)?;
                left = MathExpr::Bin(op, Box::new(left), Box::new(right));
            }
            Some(MathTok::Id(_) | MathTok::LParen) => {
                let right = parse_unary(tokens, pos, depth + 1)?;
                left = MathExpr::Bin('*', Box::new(left), Box::new(right));
            }
            _ => break,
        }
    }
    Ok(left)
}

fn parse_unary(tokens: &[MathTok], pos: &mut usize, depth: usize) -> Result<MathExpr, String> {
    if depth > MAX_EXPR_DEPTH {
        return Err("Math expression nesting limit exceeded.".to_owned());
    }
    if let Some(MathTok::Op(op @ ('+' | '-'))) = tokens.get(*pos) {
        let op = *op;
        *pos += 1;
        let operand = parse_unary(tokens, pos, depth + 1)?;
        return Ok(if op == '-' {
            MathExpr::Neg(Box::new(operand))
        } else {
            operand
        });
    }
    parse_power(tokens, pos, depth + 1)
}

fn parse_power(tokens: &[MathTok], pos: &mut usize, depth: usize) -> Result<MathExpr, String> {
    if depth > MAX_EXPR_DEPTH {
        return Err("Math expression nesting limit exceeded.".to_owned());
    }
    let base = parse_primary(tokens, pos, depth + 1)?;
    if matches!(tokens.get(*pos), Some(MathTok::Op('^'))) {
        *pos += 1;
        let exp = parse_unary(tokens, pos, depth + 1)?;
        return Ok(MathExpr::Bin('^', Box::new(base), Box::new(exp)));
    }
    Ok(base)
}

fn parse_primary(tokens: &[MathTok], pos: &mut usize, depth: usize) -> Result<MathExpr, String> {
    if depth > MAX_EXPR_DEPTH {
        return Err("Math expression nesting limit exceeded.".to_owned());
    }
    let tok = tokens
        .get(*pos)
        .cloned()
        .ok_or_else(|| "Unexpected end of math expression.".to_owned())?;
    *pos += 1;
    match tok {
        MathTok::Num(n) => Ok(MathExpr::Num(n)),
        MathTok::LParen => {
            let inner = parse_expr(tokens, pos, depth + 1)?;
            if !matches!(tokens.get(*pos), Some(MathTok::RParen)) {
                return Err("Unclosed parenthesis in math expression.".to_owned());
            }
            *pos += 1;
            Ok(inner)
        }
        MathTok::Id(name) => {
            if matches!(tokens.get(*pos), Some(MathTok::LParen)) {
                if !is_supported_math_func(&name) {
                    return Err(format!("Unsupported math function \"{name}\"."));
                }
                *pos += 1;
                let mut args = Vec::new();
                if !matches!(tokens.get(*pos), Some(MathTok::RParen)) {
                    args.push(parse_expr(tokens, pos, depth + 1)?);
                    while matches!(tokens.get(*pos), Some(MathTok::Comma)) {
                        *pos += 1;
                        args.push(parse_expr(tokens, pos, depth + 1)?);
                    }
                }
                if !matches!(tokens.get(*pos), Some(MathTok::RParen)) {
                    return Err(format!("Unclosed call to {name}()."));
                }
                *pos += 1;
                Ok(MathExpr::Call(name, args))
            } else {
                Ok(MathExpr::Var(name))
            }
        }
        _ => Err("Unexpected token in math expression.".to_owned()),
    }
}

pub fn eval_math(expr: &str, vars: &BTreeMap<String, f64>) -> Result<f64, String> {
    Ok(MathExpr::compile(expr)?.eval(vars))
}

// ---------- Partial JSON healer for progressive streaming ----------

#[derive(Debug, Clone, PartialEq, Eq)]
enum JTokKind {
    LBrace,
    RBrace,
    LBracket,
    RBracket,
    Colon,
    Comma,
    String,
    Literal,
}

#[derive(Debug, Clone)]
struct JTok {
    kind: JTokKind,
    raw: String,
}

pub fn heal_partial_json(raw: &str) -> Option<String> {
    let text = raw.trim();
    if text.is_empty() || text.len() > MAX_JSON_BYTES || !text.starts_with('{') {
        return None;
    }
    let bytes = text.as_bytes();
    let mut tokens: Vec<JTok> = Vec::new();
    let mut stack: Vec<char> = Vec::new();
    let mut i = 0usize;

    while i < bytes.len() {
        let ch = bytes[i] as char;
        if ch.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        match ch {
            '{' => {
                if stack.len() >= MAX_JSON_DEPTH {
                    return None;
                }
                stack.push('{');
                tokens.push(JTok {
                    kind: JTokKind::LBrace,
                    raw: "{".to_owned(),
                });
                i += 1;
            }
            '[' => {
                if stack.len() >= MAX_JSON_DEPTH {
                    return None;
                }
                stack.push('[');
                tokens.push(JTok {
                    kind: JTokKind::LBracket,
                    raw: "[".to_owned(),
                });
                i += 1;
            }
            '}' => {
                if stack.last().copied() != Some('{') {
                    return None;
                }
                stack.pop();
                tokens.push(JTok {
                    kind: JTokKind::RBrace,
                    raw: "}".to_owned(),
                });
                i += 1;
            }
            ']' => {
                if stack.last().copied() != Some('[') {
                    return None;
                }
                stack.pop();
                tokens.push(JTok {
                    kind: JTokKind::RBracket,
                    raw: "]".to_owned(),
                });
                i += 1;
            }
            ':' => {
                tokens.push(JTok {
                    kind: JTokKind::Colon,
                    raw: ":".to_owned(),
                });
                i += 1;
            }
            ',' => {
                tokens.push(JTok {
                    kind: JTokKind::Comma,
                    raw: ",".to_owned(),
                });
                i += 1;
            }
            '"' => {
                let mut j = i + 1;
                let mut escaped = false;
                let mut closed = false;
                while j < bytes.len() {
                    let b = bytes[j];
                    if escaped {
                        escaped = false;
                        j += 1;
                        continue;
                    }
                    if b == b'\\' {
                        escaped = true;
                        j += 1;
                        continue;
                    }
                    if b == b'"' {
                        closed = true;
                        j += 1;
                        break;
                    }
                    j += 1;
                }
                if !closed {
                    break;
                }
                tokens.push(JTok {
                    kind: JTokKind::String,
                    raw: text[i..j].to_owned(),
                });
                i = j;
            }
            '-' | '0'..='9' => {
                let mut j = i;
                if bytes[j] == b'-' {
                    j += 1;
                }
                while j < bytes.len() && bytes[j].is_ascii_digit() {
                    j += 1;
                }
                if j < bytes.len() && bytes[j] == b'.' {
                    j += 1;
                    while j < bytes.len() && bytes[j].is_ascii_digit() {
                        j += 1;
                    }
                }
                if j < bytes.len() && (bytes[j] == b'e' || bytes[j] == b'E') {
                    j += 1;
                    if j < bytes.len() && (bytes[j] == b'+' || bytes[j] == b'-') {
                        j += 1;
                    }
                    while j < bytes.len() && bytes[j].is_ascii_digit() {
                        j += 1;
                    }
                }
                let slice = &text[i..j];
                let at_end = j == bytes.len();
                let valid = serde_json::from_str::<f64>(slice)
                    .ok()
                    .is_some_and(f64::is_finite)
                    && !slice.ends_with('.')
                    && !slice.ends_with('e')
                    && !slice.ends_with('E')
                    && !slice.ends_with('+')
                    && !slice.ends_with('-');
                if !valid {
                    if at_end {
                        break;
                    }
                    return None;
                }
                if at_end && !stack.is_empty() {
                    break;
                }
                tokens.push(JTok {
                    kind: JTokKind::Literal,
                    raw: slice.to_owned(),
                });
                i = j;
            }
            't' | 'f' | 'n' => {
                let rest = &text[i..];
                let mut matched = None;
                for kw in ["true", "false", "null"] {
                    if let Some(after) = rest.strip_prefix(kw) {
                        if after.is_empty()
                            || after
                                .bytes()
                                .next()
                                .is_some_and(|b| b.is_ascii_whitespace() || b",}]".contains(&b))
                        {
                            matched = Some(kw);
                            break;
                        }
                    }
                }
                if let Some(kw) = matched {
                    tokens.push(JTok {
                        kind: JTokKind::Literal,
                        raw: kw.to_owned(),
                    });
                    i += kw.len();
                } else {
                    if ["true", "false", "null"]
                        .iter()
                        .any(|kw| kw.starts_with(rest))
                    {
                        break;
                    }
                    return None;
                }
            }
            _ => return None,
        }
    }

    let mut changed = true;
    while changed && !tokens.is_empty() {
        changed = false;
        let top = tokens.last().unwrap().kind.clone();
        let container = stack.last().copied();
        let dangling_key = container == Some('{')
            && top == JTokKind::String
            && tokens.len() >= 2
            && matches!(
                tokens[tokens.len() - 2].kind,
                JTokKind::LBrace | JTokKind::Comma
            );
        if matches!(top, JTokKind::Comma | JTokKind::Colon) || dangling_key {
            tokens.pop();
            changed = true;
        }
    }

    if tokens.is_empty() {
        return None;
    }
    let mut out = String::with_capacity(text.len() + stack.len());
    for t in &tokens {
        out.push_str(&t.raw);
    }
    for &open in stack.iter().rev() {
        out.push(if open == '{' { '}' } else { ']' });
    }
    Some(out)
}

// ---------- Normalized block types ----------

#[derive(Debug, Clone, PartialEq)]
pub struct ActionSpec {
    pub label: String,
    pub prompt: String,
    pub primary: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChartSeries {
    pub name: String,
    pub values: Vec<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChartSpec {
    pub variant: String,
    pub unit: String,
    pub prefix: String,
    pub decimals: Option<usize>,
    pub labels: Vec<String>,
    pub series: Vec<ChartSeries>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PlotCurve {
    pub label: String,
    pub expr: String,
    pub samples: Vec<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PlotParam {
    pub name: String,
    pub label: String,
    pub min: f64,
    pub max: f64,
    pub value: f64,
    pub unit: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PlotSpec {
    pub x_min: f64,
    pub x_max: f64,
    pub curves: Vec<PlotCurve>,
    pub params: Vec<PlotParam>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CalcInput {
    pub name: String,
    pub label: String,
    pub min: f64,
    pub max: f64,
    pub value: f64,
    pub prefix: String,
    pub unit: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CalcOutput {
    pub label: String,
    pub expr: String,
    pub formatted: String,
    pub value: f64,
    pub highlight: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CalcSpec {
    pub inputs: Vec<CalcInput>,
    pub outputs: Vec<CalcOutput>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MetricItem {
    pub label: String,
    pub value: String,
    pub delta: String,
    pub trend: String,
    pub sparkline: Vec<f64>,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MetricSpec {
    pub items: Vec<MetricItem>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CompareColumn {
    pub label: String,
    pub badge: String,
    pub highlight: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum CompareCell {
    Bool(bool),
    Text(String),
}

#[derive(Debug, Clone, PartialEq)]
pub struct CompareRow {
    pub feature: String,
    pub values: Vec<CompareCell>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CompareSpec {
    pub feature_label: String,
    pub columns: Vec<CompareColumn>,
    pub rows: Vec<CompareRow>,
    pub sortable: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MapPin {
    pub label: String,
    pub lat: f64,
    pub lng: f64,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MapSpec {
    pub pins: Vec<MapPin>,
    pub is_route: bool,
    pub distance_km: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GroupChild {
    pub tab_label: String,
    pub block: PreparedBlock,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GroupSpec {
    pub layout: String,
    pub state: BTreeMap<String, f64>,
    pub items: Vec<GroupChild>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum UiBlockKind {
    Chart(ChartSpec),
    Plot(PlotSpec),
    Calc(CalcSpec),
    Metric(MetricSpec),
    Compare(CompareSpec),
    Map(MapSpec),
    Group(GroupSpec),
}

#[derive(Debug, Clone, PartialEq)]
pub struct PreparedBlock {
    pub block_type: String,
    pub title: Option<String>,
    pub subtitle: Option<String>,
    pub kind: UiBlockKind,
    pub actions: Vec<ActionSpec>,
    pub state: BTreeMap<String, f64>,
    pub skipped: usize,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedSpec {
    pub block_type: String,
    pub spec: Value,
    pub partial: bool,
}

pub fn parse_spec(raw: &str) -> Result<ParsedSpec, String> {
    let text = raw.trim();
    if text.is_empty() {
        return Err("Empty block.".to_owned());
    }
    if text.len() > MAX_JSON_BYTES {
        return Err("Visual spec exceeds 64 KiB limit.".to_owned());
    }
    let value: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    let Some(obj) = value.as_object() else {
        return Err("Visual spec must be a JSON object.".to_owned());
    };
    let ty = obj
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !is_supported_type(&ty) {
        return Err(format!("Unsupported clanker-ui type \"{ty}\"."));
    }
    Ok(ParsedSpec {
        block_type: ty,
        spec: value,
        partial: false,
    })
}

pub fn parse_partial_spec(raw: &str) -> Result<ParsedSpec, String> {
    if let Ok(strict) = parse_spec(raw) {
        return Ok(strict);
    }
    let text = raw.trim();
    if text.is_empty() {
        return Err("Empty block.".to_owned());
    }
    if text.len() > MAX_JSON_BYTES {
        return Err("Visual spec exceeds 64 KiB limit.".to_owned());
    }
    let healed = heal_partial_json(text).ok_or_else(|| "Invalid partial JSON.".to_owned())?;
    let value: Value = serde_json::from_str(&healed).map_err(|e| e.to_string())?;
    let Some(obj) = value.as_object() else {
        return Err("Visual spec must be a JSON object.".to_owned());
    };
    let ty = obj
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !is_supported_type(&ty) {
        return Err(format!("Unsupported clanker-ui type \"{ty}\"."));
    }
    Ok(ParsedSpec {
        block_type: ty,
        spec: value,
        partial: true,
    })
}

pub fn haversine_km(a: &MapPin, b: &MapPin) -> f64 {
    const R: f64 = 6371.0;
    let d_lat = (b.lat - a.lat).to_radians();
    let d_lng = (b.lng - a.lng).to_radians();
    let h = (d_lat / 2.0).sin().powi(2)
        + a.lat.to_radians().cos() * b.lat.to_radians().cos() * (d_lng / 2.0).sin().powi(2);
    2.0 * R * h.sqrt().asin()
}

pub fn interpolate_template(template: &str, state: &BTreeMap<String, f64>) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(open) = rest.find("{{") {
        out.push_str(&rest[..open]);
        let after_open = &rest[open + 2..];
        if let Some(close) = after_open.find("}}") {
            let key = after_open[..close].trim();
            if let Some(&val) = state.get(key) {
                if val.is_finite() {
                    out.push_str(&format_number(val, None, "", ""));
                } else {
                    out.push_str(&rest[open..open + 2 + close + 2]);
                }
            } else {
                out.push_str(&rest[open..open + 2 + close + 2]);
            }
            rest = &after_open[close + 2..];
        } else {
            out.push_str(&rest[open..]);
            rest = "";
        }
    }
    out.push_str(rest);
    out
}

fn normalize_actions(
    raw: Option<&Value>,
    skipped: &mut usize,
    warnings: &mut Vec<String>,
) -> Vec<ActionSpec> {
    let Some(arr) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (idx, item) in arr.iter().take(MAX_ACTIONS).enumerate() {
        let Some(obj) = item.as_object() else {
            *skipped += 1;
            if warnings.len() < 6 {
                warnings.push(format!("Action {} invalid", idx + 1));
            }
            continue;
        };
        let label = obj
            .get("label")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .chars()
            .take(48)
            .collect::<String>();
        let prompt = obj
            .get("prompt")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .chars()
            .take(MAX_ACTION_PROMPT)
            .collect::<String>();
        if label.is_empty() || prompt.is_empty() {
            *skipped += 1;
            if warnings.len() < 6 {
                warnings.push(format!("Action {} missing label or prompt", idx + 1));
            }
            continue;
        }
        let primary = obj.get("variant").and_then(Value::as_str) == Some("primary");
        out.push(ActionSpec {
            label,
            prompt,
            primary,
        });
    }
    out
}

fn normalize_state(
    raw: Option<&Value>,
    skipped: &mut usize,
    warnings: &mut Vec<String>,
) -> BTreeMap<String, f64> {
    let mut out = BTreeMap::new();
    let Some(obj) = raw.and_then(Value::as_object) else {
        return out;
    };
    for (raw_k, raw_v) in obj.iter().take(MAX_STATE_KEYS) {
        let key = sanitize_ident(raw_k);
        let Some(num) = finite_value(Some(raw_v)) else {
            *skipped += 1;
            if warnings.len() < 6 {
                warnings.push(format!("State \"{raw_k}\" invalid"));
            }
            continue;
        };
        if key.is_empty() {
            *skipped += 1;
            if warnings.len() < 6 {
                warnings.push(format!("State \"{raw_k}\" forbidden"));
            }
            continue;
        }
        out.insert(key, num.clamp(-1e12, 1e12));
    }
    out
}

fn opt_str(obj: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    obj.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

pub fn prepare_spec(spec: &Value) -> Result<PreparedBlock, String> {
    prepare_spec_inner(spec, true, None)
}

fn prepare_spec_inner(
    spec: &Value,
    allow_group: bool,
    shared_state: Option<&BTreeMap<String, f64>>,
) -> Result<PreparedBlock, String> {
    let Some(obj) = spec.as_object() else {
        return Err("Invalid spec.".to_owned());
    };
    let ty = obj
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !is_supported_type(&ty) {
        return Err(format!("Unsupported clanker-ui type \"{ty}\"."));
    }

    let mut skipped = 0usize;
    let mut warnings = Vec::new();
    let actions = normalize_actions(obj.get("actions"), &mut skipped, &mut warnings);
    let title = opt_str(obj, "title");
    let subtitle = opt_str(obj, "subtitle");

    let mut local_state = shared_state.cloned().unwrap_or_default();

    let kind = match ty.as_str() {
        "group" => {
            if !allow_group {
                return Err("Nested group blocks are not supported.".to_owned());
            }
            let layout = match obj.get("layout").and_then(Value::as_str) {
                Some("grid") => "grid",
                Some("tabs") => "tabs",
                _ => "stack",
            }
            .to_owned();
            let mut state = normalize_state(obj.get("state"), &mut skipped, &mut warnings);
            let raw_children = obj
                .get("items")
                .or_else(|| obj.get("blocks"))
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or(&[]);

            // Pre-seed state from child calc inputs / plot params
            for child in raw_children.iter().take(MAX_GROUP_ITEMS) {
                if let Some(cobj) = child.as_object() {
                    for arr_key in ["inputs", "params"] {
                        if let Some(arr) = cobj.get(arr_key).and_then(Value::as_array) {
                            for entry in arr.iter().take(12) {
                                if let Some(eobj) = entry.as_object() {
                                    let k = sanitize_ident(
                                        eobj.get("name").and_then(Value::as_str).unwrap_or(""),
                                    );
                                    if !k.is_empty() && !state.contains_key(&k) {
                                        if let Some(v) = finite_value(eobj.get("value")) {
                                            state.insert(k, v);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            let mut items = Vec::new();
            for (idx, child) in raw_children.iter().take(MAX_GROUP_ITEMS).enumerate() {
                match prepare_spec_inner(child, false, Some(&state)) {
                    Ok(prepared) => {
                        if prepared.skipped > 0 {
                            skipped += prepared.skipped;
                            for w in &prepared.warnings {
                                if warnings.len() < 6 {
                                    warnings.push(w.clone());
                                }
                            }
                        }
                        let tab_label = child
                            .get("tabLabel")
                            .and_then(Value::as_str)
                            .or(prepared.title.as_deref())
                            .unwrap_or(prepared.block_type.as_str())
                            .trim()
                            .chars()
                            .take(36)
                            .collect::<String>();
                        items.push(GroupChild {
                            tab_label,
                            block: prepared,
                        });
                    }
                    Err(err) => {
                        skipped += 1;
                        if warnings.len() < 6 {
                            warnings.push(format!("Child {}: {err}", idx + 1));
                        }
                    }
                }
            }
            if items.is_empty() {
                return Err("Group block requires at least one valid child block.".to_owned());
            }
            local_state = state.clone();
            UiBlockKind::Group(GroupSpec {
                layout,
                state,
                items,
            })
        }
        "chart" => {
            let variant = match obj.get("variant").and_then(Value::as_str) {
                Some(v @ ("bar" | "hbar" | "line" | "area" | "donut")) => v.to_owned(),
                _ => "bar".to_owned(),
            };
            let unit = obj
                .get("unit")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let prefix = obj
                .get("prefix")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let decimals = obj
                .get("decimals")
                .and_then(Value::as_u64)
                .map(|d| (d as usize).min(6));
            let mut labels: Vec<String> = Vec::new();
            let mut series: Vec<ChartSeries> = Vec::new();

            if let Some(raw_series) = obj
                .get("series")
                .and_then(Value::as_array)
                .filter(|a| !a.is_empty())
            {
                if let Some(raw_labels) = obj.get("labels").and_then(Value::as_array) {
                    labels = raw_labels
                        .iter()
                        .take(60)
                        .map(value_to_display_string)
                        .collect();
                }
                for (idx, s) in raw_series.iter().take(6).enumerate() {
                    let Some(vals_arr) = s.get("values").and_then(Value::as_array) else {
                        skipped += 1;
                        if warnings.len() < 6 {
                            warnings.push(format!("Series {} missing values", idx + 1));
                        }
                        continue;
                    };
                    let vals: Vec<Option<f64>> = vals_arr
                        .iter()
                        .take(60)
                        .map(|v| finite_value(Some(v)))
                        .collect();
                    if !vals.iter().any(Option::is_some) {
                        skipped += 1;
                        if warnings.len() < 6 {
                            warnings.push(format!("Series {} has no finite numbers", idx + 1));
                        }
                        continue;
                    }
                    let name = s
                        .get("name")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned)
                        .unwrap_or_else(|| format!("Series {}", series.len() + 1));
                    series.push(ChartSeries {
                        name,
                        values: vals.into_iter().map(|v| v.unwrap_or(0.0)).collect(),
                    });
                }
                if labels.is_empty() {
                    if let Some(first) = series.first() {
                        labels = (1..=first.values.len()).map(|i| i.to_string()).collect();
                    }
                }
            } else if let Some(raw_data) = obj
                .get("data")
                .and_then(Value::as_array)
                .filter(|a| !a.is_empty())
            {
                let mut rows = Vec::new();
                for (idx, d) in raw_data.iter().take(60).enumerate() {
                    let Some(val) = finite_value(d.get("value")) else {
                        skipped += 1;
                        if warnings.len() < 6 {
                            warnings.push(format!("Row {} missing numeric value", idx + 1));
                        }
                        continue;
                    };
                    let lbl = d
                        .get("label")
                        .or_else(|| d.get("name"))
                        .map(value_to_display_string)
                        .unwrap_or_else(|| (rows.len() + 1).to_string());
                    rows.push((lbl, val));
                }
                if !rows.is_empty() {
                    labels = rows.iter().map(|(l, _)| l.clone()).collect();
                    series.push(ChartSeries {
                        name: opt_str(obj, "seriesName")
                            .or_else(|| title.clone())
                            .unwrap_or_else(|| "Value".to_owned()),
                        values: rows.into_iter().map(|(_, v)| v).collect(),
                    });
                }
            }
            if labels.is_empty() || series.is_empty() {
                return Err("Chart requires non-empty data or series.".to_owned());
            }
            UiBlockKind::Chart(ChartSpec {
                variant,
                unit,
                prefix,
                decimals,
                labels,
                series,
            })
        }
        "plot" => {
            let x_min = clamp_num(obj.get("domain").and_then(|d| d.get(0)), -1e6, 1e6, -10.0);
            let x_max = clamp_num(obj.get("domain").and_then(|d| d.get(1)), -1e6, 1e6, 10.0);
            if x_max <= x_min {
                return Err("Plot domain must satisfy xMax > xMin.".to_owned());
            }
            let mut params = Vec::new();
            if let Some(raw_params) = obj.get("params").and_then(Value::as_array) {
                for (idx, p) in raw_params.iter().take(6).enumerate() {
                    let Some(pobj) = p.as_object() else {
                        skipped += 1;
                        if warnings.len() < 6 {
                            warnings.push(format!("Param {} invalid", idx + 1));
                        }
                        continue;
                    };
                    let raw_name = pobj.get("name").and_then(Value::as_str).unwrap_or("");
                    let name = if raw_name.is_empty() {
                        format!("p{}", params.len() + 1)
                    } else {
                        sanitize_ident(raw_name)
                    };
                    if name.is_empty() {
                        skipped += 1;
                        if warnings.len() < 6 {
                            warnings.push(format!("Param \"{raw_name}\" forbidden"));
                        }
                        continue;
                    }
                    let min_v = clamp_num(pobj.get("min"), -1e6, 1e6, -5.0);
                    let max_v = clamp_num(pobj.get("max"), -1e6, 1e6, 5.0);
                    let lo = min_v.min(max_v);
                    let hi = min_v.max(max_v);
                    let value = local_state
                        .get(&name)
                        .copied()
                        .unwrap_or_else(|| clamp_num(pobj.get("value"), lo, hi, (lo + hi) / 2.0));
                    local_state.entry(name.clone()).or_insert(value);
                    params.push(PlotParam {
                        label: opt_str(pobj, "label").unwrap_or_else(|| name.clone()),
                        name,
                        min: lo,
                        max: hi,
                        value,
                        unit: pobj
                            .get("unit")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned(),
                    });
                }
            }

            let raw_curves: Vec<(String, Option<String>)> = if let Some(arr) = obj
                .get("curves")
                .and_then(Value::as_array)
                .filter(|a| !a.is_empty())
            {
                arr.iter()
                    .take(8)
                    .map(|c| match c {
                        Value::String(s) => (s.clone(), None),
                        Value::Object(m) => (
                            m.get("expr")
                                .or_else(|| m.get("fn"))
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_owned(),
                            opt_str(m, "label"),
                        ),
                        _ => (String::new(), None),
                    })
                    .collect()
            } else if let Some(expr) = obj
                .get("fn")
                .or_else(|| obj.get("expr"))
                .and_then(Value::as_str)
            {
                vec![(expr.to_owned(), opt_str(obj, "label"))]
            } else {
                Vec::new()
            };

            let mut curves = Vec::new();
            for (idx, (expr, label)) in raw_curves.into_iter().enumerate() {
                match MathExpr::compile(&expr) {
                    Ok(compiled) => {
                        let mut samples = Vec::with_capacity(32);
                        let mut eval_vars = local_state.clone();
                        for s_i in 0..32 {
                            let x = x_min + (s_i as f64 / 31.0) * (x_max - x_min);
                            eval_vars.insert("x".to_owned(), x);
                            samples.push(compiled.eval(&eval_vars));
                        }
                        curves.push(PlotCurve {
                            label: label.unwrap_or_else(|| expr.clone()),
                            expr,
                            samples,
                        });
                    }
                    Err(err) => {
                        skipped += 1;
                        if warnings.len() < 6 {
                            warnings.push(format!("Curve {}: {err}", idx + 1));
                        }
                    }
                }
            }
            if curves.is_empty() {
                return Err("Plot requires at least one valid math expression.".to_owned());
            }
            UiBlockKind::Plot(PlotSpec {
                x_min,
                x_max,
                curves,
                params,
            })
        }
        "calc" => {
            let mut inputs = Vec::new();
            if let Some(raw_inputs) = obj.get("inputs").and_then(Value::as_array) {
                for (idx, inp) in raw_inputs.iter().take(12).enumerate() {
                    let Some(iobj) = inp.as_object() else {
                        skipped += 1;
                        if warnings.len() < 6 {
                            warnings.push(format!("Input {} invalid", idx + 1));
                        }
                        continue;
                    };
                    let raw_name = iobj.get("name").and_then(Value::as_str).unwrap_or("");
                    let name = if raw_name.is_empty() {
                        format!("v{}", inputs.len() + 1)
                    } else {
                        sanitize_ident(raw_name)
                    };
                    if name.is_empty() {
                        skipped += 1;
                        if warnings.len() < 6 {
                            warnings.push(format!("Input \"{raw_name}\" forbidden"));
                        }
                        continue;
                    }
                    let min_v = clamp_num(iobj.get("min"), -1e12, 1e12, 0.0);
                    let max_v = clamp_num(iobj.get("max"), -1e12, 1e12, 100.0);
                    let lo = min_v.min(max_v);
                    let hi = min_v.max(max_v);
                    let value = local_state
                        .get(&name)
                        .copied()
                        .unwrap_or_else(|| clamp_num(iobj.get("value"), lo, hi, lo));
                    local_state.entry(name.clone()).or_insert(value);
                    inputs.push(CalcInput {
                        label: opt_str(iobj, "label").unwrap_or_else(|| name.clone()),
                        name,
                        min: lo,
                        max: hi,
                        value,
                        prefix: iobj
                            .get("prefix")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned(),
                        unit: iobj
                            .get("unit")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned(),
                    });
                }
            }
            let mut outputs = Vec::new();
            if let Some(raw_outputs) = obj.get("outputs").and_then(Value::as_array) {
                for (idx, o) in raw_outputs.iter().take(12).enumerate() {
                    let Some(oobj) = o.as_object() else {
                        skipped += 1;
                        if warnings.len() < 6 {
                            warnings.push(format!("Output {} invalid", idx + 1));
                        }
                        continue;
                    };
                    let expr = oobj
                        .get("expr")
                        .or_else(|| oobj.get("formula"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_owned();
                    match MathExpr::compile(&expr) {
                        Ok(compiled) => {
                            let val = compiled.eval(&local_state);
                            let decimals = oobj
                                .get("decimals")
                                .and_then(Value::as_u64)
                                .map(|d| (d as usize).min(6));
                            let prefix = oobj.get("prefix").and_then(Value::as_str).unwrap_or("");
                            let unit = oobj.get("unit").and_then(Value::as_str).unwrap_or("");
                            let highlight = oobj
                                .get("highlight")
                                .and_then(Value::as_bool)
                                .unwrap_or(false)
                                || outputs.is_empty();
                            outputs.push(CalcOutput {
                                label: opt_str(oobj, "label")
                                    .unwrap_or_else(|| format!("Result {}", outputs.len() + 1)),
                                expr,
                                formatted: format_number(val, decimals, prefix, unit),
                                value: val,
                                highlight,
                            });
                        }
                        Err(err) => {
                            skipped += 1;
                            if warnings.len() < 6 {
                                warnings.push(format!("Output {}: {err}", idx + 1));
                            }
                        }
                    }
                }
            }
            if outputs.is_empty() {
                return Err("Calc block requires at least one valid output expression.".to_owned());
            }
            UiBlockKind::Calc(CalcSpec { inputs, outputs })
        }
        "metric" => {
            let mut items = Vec::new();
            if let Some(raw_items) = obj.get("items").and_then(Value::as_array) {
                for (idx, item) in raw_items.iter().take(12).enumerate() {
                    let Some(iobj) = item.as_object() else {
                        skipped += 1;
                        if warnings.len() < 6 {
                            warnings.push(format!("Item {} invalid", idx + 1));
                        }
                        continue;
                    };
                    let expr = iobj
                        .get("expr")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    let computed = if let Some(e) = expr {
                        match MathExpr::compile(e) {
                            Ok(c) => {
                                let v = c.eval(&local_state);
                                let decimals = iobj
                                    .get("decimals")
                                    .and_then(Value::as_u64)
                                    .map(|d| (d as usize).min(6));
                                let prefix =
                                    iobj.get("prefix").and_then(Value::as_str).unwrap_or("");
                                let unit = iobj.get("unit").and_then(Value::as_str).unwrap_or("");
                                Some(format_number(v, decimals, prefix, unit))
                            }
                            Err(err) => {
                                skipped += 1;
                                if warnings.len() < 6 {
                                    warnings.push(format!("Item {}: {err}", idx + 1));
                                }
                                continue;
                            }
                        }
                    } else {
                        None
                    };
                    let static_val = iobj
                        .get("value")
                        .filter(|v| !v.is_null())
                        .map(value_to_display_string)
                        .filter(|s| !s.trim().is_empty());
                    let Some(value) = computed.or(static_val) else {
                        skipped += 1;
                        if warnings.len() < 6 {
                            warnings.push(format!("Item {} missing value", idx + 1));
                        }
                        continue;
                    };
                    let trend = match iobj.get("trend").and_then(Value::as_str) {
                        Some("up") => "up",
                        Some("down") => "down",
                        _ => "flat",
                    }
                    .to_owned();
                    let sparkline = iobj
                        .get("sparkline")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .take(40)
                                .filter_map(|v| finite_value(Some(v)))
                                .collect()
                        })
                        .unwrap_or_default();
                    items.push(MetricItem {
                        label: opt_str(iobj, "label").unwrap_or_else(|| "Metric".to_owned()),
                        value,
                        delta: opt_str(iobj, "delta").unwrap_or_default(),
                        trend,
                        sparkline,
                        note: opt_str(iobj, "note").unwrap_or_default(),
                    });
                }
            }
            if items.is_empty() {
                return Err("Metric block requires at least one valid item.".to_owned());
            }
            UiBlockKind::Metric(MetricSpec { items })
        }
        "compare" => {
            let mut columns = Vec::new();
            if let Some(raw_cols) = obj.get("columns").and_then(Value::as_array) {
                for (idx, c) in raw_cols.iter().take(8).enumerate() {
                    match c {
                        Value::String(s) if !s.trim().is_empty() => columns.push(CompareColumn {
                            label: s.trim().to_owned(),
                            badge: String::new(),
                            highlight: false,
                        }),
                        Value::Object(m) => {
                            if let Some(label) = opt_str(m, "label") {
                                columns.push(CompareColumn {
                                    label,
                                    badge: opt_str(m, "badge").unwrap_or_default(),
                                    highlight: m
                                        .get("highlight")
                                        .and_then(Value::as_bool)
                                        .unwrap_or(false),
                                });
                            } else {
                                skipped += 1;
                                if warnings.len() < 6 {
                                    warnings.push(format!("Column {} invalid", idx + 1));
                                }
                            }
                        }
                        _ => {
                            skipped += 1;
                            if warnings.len() < 6 {
                                warnings.push(format!("Column {} invalid", idx + 1));
                            }
                        }
                    }
                }
            }
            let mut rows = Vec::new();
            if let Some(raw_rows) = obj.get("rows").and_then(Value::as_array) {
                for (idx, r) in raw_rows.iter().take(40).enumerate() {
                    let Some(robj) = r.as_object() else {
                        skipped += 1;
                        if warnings.len() < 6 {
                            warnings.push(format!("Row {} invalid", idx + 1));
                        }
                        continue;
                    };
                    let feature = opt_str(robj, "feature")
                        .or_else(|| opt_str(robj, "label"))
                        .unwrap_or_default();
                    let Some(vals) = robj
                        .get("values")
                        .and_then(Value::as_array)
                        .filter(|a| !a.is_empty())
                    else {
                        skipped += 1;
                        if warnings.len() < 6 {
                            warnings.push(format!("Row {} incomplete", idx + 1));
                        }
                        continue;
                    };
                    if feature.is_empty() {
                        skipped += 1;
                        if warnings.len() < 6 {
                            warnings.push(format!("Row {} incomplete", idx + 1));
                        }
                        continue;
                    }
                    let cells = vals
                        .iter()
                        .map(|v| match v {
                            Value::Bool(b) => CompareCell::Bool(*b),
                            Value::Null => CompareCell::Text("—".to_owned()),
                            other => CompareCell::Text(value_to_display_string(other)),
                        })
                        .collect();
                    rows.push(CompareRow {
                        feature,
                        values: cells,
                    });
                }
            }
            if columns.is_empty() || rows.is_empty() {
                return Err("Compare block requires columns and rows.".to_owned());
            }
            let sortable =
                obj.get("sortable").and_then(Value::as_bool) != Some(false) && rows.len() >= 2;
            UiBlockKind::Compare(CompareSpec {
                feature_label: opt_str(obj, "featureLabel")
                    .unwrap_or_else(|| "Criteria".to_owned()),
                columns,
                rows,
                sortable,
            })
        }
        "map" => {
            let raw_pins = obj
                .get("pins")
                .or_else(|| obj.get("points"))
                .or_else(|| obj.get("markers"))
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let mut pins = Vec::new();
            for p in raw_pins.iter().take(40) {
                let lat = finite_value(p.get("lat").or_else(|| p.get("latitude")));
                let lng = finite_value(
                    p.get("lng")
                        .or_else(|| p.get("lon"))
                        .or_else(|| p.get("longitude")),
                );
                match (lat, lng) {
                    (Some(la), Some(lo))
                        if (-90.0..=90.0).contains(&la) && (-180.0..=180.0).contains(&lo) =>
                    {
                        let label = p
                            .get("label")
                            .or_else(|| p.get("name"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(ToOwned::to_owned)
                            .unwrap_or_else(|| format!("Pin {}", pins.len() + 1));
                        let note = p
                            .get("note")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim()
                            .to_owned();
                        pins.push(MapPin {
                            label,
                            lat: la,
                            lng: lo,
                            note,
                        });
                    }
                    _ => {
                        skipped += 1;
                        if warnings.len() < 6 {
                            warnings.push("Pin has out-of-range or missing coordinates".to_owned());
                        }
                    }
                }
            }
            if pins.is_empty() {
                return Err("Map block requires at least one pin with valid lat/lng.".to_owned());
            }
            let is_route =
                obj.get("route").and_then(Value::as_bool).unwrap_or(false) && pins.len() >= 2;
            let mut distance_km = 0.0;
            if is_route {
                for w in pins.windows(2) {
                    distance_km += haversine_km(&w[0], &w[1]);
                }
            }
            UiBlockKind::Map(MapSpec {
                pins,
                is_route,
                distance_km,
            })
        }
        _ => return Err(format!("Unsupported clanker-ui type \"{ty}\".")),
    };

    Ok(PreparedBlock {
        block_type: ty,
        title,
        subtitle,
        kind,
        actions,
        state: local_state,
        skipped,
        warnings,
    })
}

fn value_to_display_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Null => "—".to_owned(),
        other => other.to_string(),
    }
}

// ---------- Markdown fence extractor for GPUI transcript ----------

// A prepared block is built once per transcript render; boxing it would ripple through every match site for no gain.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, PartialEq)]
pub enum UiBlockOutcome {
    Ready {
        block: PreparedBlock,
        streaming: bool,
    },
    Pending {
        label: String,
    },
    Fallback {
        raw: String,
    },
}

#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, PartialEq)]
pub enum TranscriptSegment {
    Text(String),
    UiBlock(UiBlockOutcome),
}

/// Splits an assistant message into plain text spans and fenced `clanker-ui` blocks.
pub fn extract_segments(markdown: &str, turn_complete: bool) -> Vec<TranscriptSegment> {
    let mut segments = Vec::new();
    let mut text_buf = String::new();
    let mut in_cui = false;
    let mut cui_buf = String::new();

    for line in markdown.split_inclusive('\n') {
        let trimmed = line.trim_end_matches(['\r', '\n']);
        let trimmed_start = trimmed.trim_start();
        if !in_cui {
            if let Some(rest) = trimmed_start.strip_prefix("```") {
                if rest.trim().eq_ignore_ascii_case("clanker-ui") {
                    if !text_buf.trim().is_empty() {
                        segments.push(TranscriptSegment::Text(text_buf.trim().to_owned()));
                    }
                    text_buf.clear();
                    in_cui = true;
                    cui_buf.clear();
                    continue;
                }
            }
            text_buf.push_str(line);
        } else if trimmed_start == "```" {
            segments.push(TranscriptSegment::UiBlock(resolve_ui_block(&cui_buf, true)));
            cui_buf.clear();
            in_cui = false;
        } else {
            cui_buf.push_str(line);
        }
    }

    if in_cui {
        segments.push(TranscriptSegment::UiBlock(resolve_ui_block(
            &cui_buf,
            turn_complete,
        )));
    } else if !text_buf.trim().is_empty() {
        segments.push(TranscriptSegment::Text(text_buf.trim().to_owned()));
    }

    segments
}

pub fn resolve_ui_block(raw: &str, complete: bool) -> UiBlockOutcome {
    let streaming = !complete;
    let parsed = if streaming {
        parse_partial_spec(raw)
    } else {
        parse_spec(raw)
    };
    let Ok(parsed) = parsed else {
        return if streaming {
            UiBlockOutcome::Pending {
                label: "Rendering visual…".to_owned(),
            }
        } else {
            UiBlockOutcome::Fallback {
                raw: raw.trim().to_owned(),
            }
        };
    };

    match prepare_spec(&parsed.spec) {
        Ok(block) => UiBlockOutcome::Ready { block, streaming },
        Err(_) => {
            if streaming {
                let title = parsed
                    .spec
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let label = match title {
                    Some(t) => format!("Rendering {} · {t}…", parsed.block_type),
                    None => format!("Rendering {}…", parsed.block_type),
                };
                UiBlockOutcome::Pending { label }
            } else {
                UiBlockOutcome::Fallback {
                    raw: raw.trim().to_owned(),
                }
            }
        }
    }
}

/// Renders a sampled numeric series as a crisp Unicode block sparkline for native GPUI display.
pub fn unicode_sparkline(samples: &[f64]) -> String {
    const BARS: [char; 8] = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];
    let finite: Vec<f64> = samples.iter().copied().filter(|x| x.is_finite()).collect();
    if finite.is_empty() {
        return String::new();
    }
    let min = finite.iter().copied().fold(f64::INFINITY, f64::min);
    let max = finite.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let span = (max - min).max(1e-9);
    samples
        .iter()
        .map(|&v| {
            if !v.is_finite() {
                ' '
            } else {
                let idx = (((v - min) / span) * 7.0).round().clamp(0.0, 7.0) as usize;
                BARS[idx]
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn fixture(name: &str) -> Value {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../extensions/chat/test/fixtures/clanker-ui")
            .join(name);
        let text = std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("failed to read fixture {}: {e}", path.display()));
        serde_json::from_str(&text).expect("valid fixture JSON")
    }

    fn primary_count(b: &PreparedBlock) -> usize {
        match &b.kind {
            UiBlockKind::Chart(c) => c.labels.len(),
            UiBlockKind::Plot(p) => p.curves.len(),
            UiBlockKind::Calc(c) => c.outputs.len(),
            UiBlockKind::Metric(m) => m.items.len(),
            UiBlockKind::Compare(c) => c.rows.len(),
            UiBlockKind::Map(m) => m.pins.len(),
            UiBlockKind::Group(g) => g.items.len(),
        }
    }

    #[test]
    fn math_evaluator_matches_js_precedence_and_safety() {
        let mut vars = BTreeMap::new();
        vars.insert("x".to_owned(), 3.0);
        assert!((eval_math("2 + 3 * 4", &vars).unwrap() - 14.0).abs() < 1e-9);
        assert!((eval_math("-x^2", &vars).unwrap() - (-9.0)).abs() < 1e-9);
        assert!((eval_math("2^3^2", &vars).unwrap() - 512.0).abs() < 1e-9);
        assert!((eval_math("2x + 1", &vars).unwrap() - 7.0).abs() < 1e-9);
        assert!((eval_math("sin(pi/2) + cos(0)", &vars).unwrap() - 2.0).abs() < 1e-9);
        assert!(eval_math("__proto__ + 1", &vars).is_err());
        assert!(eval_math("eval(1)", &vars).is_err());
    }

    #[test]
    fn conformance_valid_fixtures() {
        let data = fixture("valid.json");
        for c in data["cases"].as_array().unwrap() {
            let id = c["id"].as_str().unwrap();
            let raw = serde_json::to_string(&c["input"]).unwrap();
            let parsed =
                parse_spec(&raw).unwrap_or_else(|e| panic!("{id}: parse_spec failed: {e}"));
            let prepared = prepare_spec(&parsed.spec)
                .unwrap_or_else(|e| panic!("{id}: prepare_spec failed: {e}"));
            let exp = &c["expected"];
            assert_eq!(prepared.block_type, exp["type"].as_str().unwrap(), "{id}");
            assert_eq!(
                prepared.skipped,
                exp["skipped"].as_u64().unwrap() as usize,
                "{id}"
            );
            match &prepared.kind {
                UiBlockKind::Chart(ch) => {
                    if let Some(v) = exp.get("variant").and_then(Value::as_str) {
                        assert_eq!(ch.variant, v, "{id}");
                    }
                    if let Some(n) = exp.get("seriesCount").and_then(Value::as_u64) {
                        assert_eq!(ch.series.len(), n as usize, "{id}");
                    }
                    if let Some(n) = exp.get("labelCount").and_then(Value::as_u64) {
                        assert_eq!(ch.labels.len(), n as usize, "{id}");
                    }
                }
                UiBlockKind::Plot(pl) => {
                    assert_eq!(
                        pl.curves.len(),
                        exp["curveCount"].as_u64().unwrap() as usize,
                        "{id}"
                    );
                    assert_eq!(
                        pl.params.len(),
                        exp["paramCount"].as_u64().unwrap() as usize,
                        "{id}"
                    );
                }
                UiBlockKind::Calc(ca) => {
                    assert_eq!(
                        ca.inputs.len(),
                        exp["inputCount"].as_u64().unwrap() as usize,
                        "{id}"
                    );
                    assert_eq!(
                        ca.outputs.len(),
                        exp["outputCount"].as_u64().unwrap() as usize,
                        "{id}"
                    );
                }
                UiBlockKind::Metric(m) => {
                    assert_eq!(
                        m.items.len(),
                        exp["itemCount"].as_u64().unwrap() as usize,
                        "{id}"
                    );
                }
                UiBlockKind::Compare(co) => {
                    assert_eq!(
                        co.columns.len(),
                        exp["colCount"].as_u64().unwrap() as usize,
                        "{id}"
                    );
                    assert_eq!(
                        co.rows.len(),
                        exp["rowCount"].as_u64().unwrap() as usize,
                        "{id}"
                    );
                }
                UiBlockKind::Map(mp) => {
                    assert_eq!(
                        mp.pins.len(),
                        exp["pinCount"].as_u64().unwrap() as usize,
                        "{id}"
                    );
                    assert_eq!(mp.is_route, exp["isRoute"].as_bool().unwrap(), "{id}");
                }
                UiBlockKind::Group(_) => unreachable!(),
            }
        }
    }

    #[test]
    fn conformance_streaming_fixtures() {
        let data = fixture("streaming.json");
        for c in data["cases"].as_array().unwrap() {
            let id = c["id"].as_str().unwrap();
            let chunks = c["chunks"].as_array().unwrap();
            let steps = c["steps"].as_array().unwrap();
            let mut acc = String::new();
            for (idx, chunk) in chunks.iter().enumerate() {
                acc.push_str(chunk.as_str().unwrap());
                let Some(step) = steps
                    .iter()
                    .find(|s| s["afterChunk"].as_u64() == Some(idx as u64))
                else {
                    continue;
                };
                let parsed = parse_partial_spec(&acc);
                assert_eq!(
                    parsed.is_ok(),
                    step["parseOk"].as_bool().unwrap(),
                    "{id} chunk {idx}: parseOk"
                );
                if let Ok(p) = parsed {
                    if let Some(t) = step.get("type").and_then(Value::as_str) {
                        assert_eq!(p.block_type, t, "{id} chunk {idx}: type");
                    }
                    if let Some(partial) = step.get("partial").and_then(Value::as_bool) {
                        assert_eq!(p.partial, partial, "{id} chunk {idx}: partial");
                    }
                    let prep = prepare_spec(&p.spec);
                    assert_eq!(
                        prep.is_ok(),
                        step["prepareOk"].as_bool().unwrap(),
                        "{id} chunk {idx}: prepareOk"
                    );
                    if let (Ok(b), Some(cnt)) = (prep, step.get("count").and_then(Value::as_u64)) {
                        assert_eq!(primary_count(&b), cnt as usize, "{id} chunk {idx}: count");
                    }
                }
            }
            let batch = parse_spec(&acc).expect("complete stream parses strictly");
            let streamed = parse_partial_spec(&acc).expect("complete stream parses via partial");
            assert_eq!(streamed.spec, batch.spec, "{id}: batch parity");
        }
    }

    #[test]
    fn conformance_recovery_fixtures() {
        let data = fixture("recovery.json");
        for c in data["cases"].as_array().unwrap() {
            let id = c["id"].as_str().unwrap();
            let raw = serde_json::to_string(&c["input"]).unwrap();
            let parsed = parse_spec(&raw).unwrap();
            let prepared = prepare_spec(&parsed.spec);
            let exp_ok = c["expected"]["ok"].as_bool().unwrap();
            assert_eq!(prepared.is_ok(), exp_ok, "{id}: ok");
            if let Ok(b) = prepared {
                assert_eq!(
                    primary_count(&b),
                    c["expected"]["count"].as_u64().unwrap() as usize,
                    "{id}: count"
                );
                assert_eq!(
                    b.skipped,
                    c["expected"]["skipped"].as_u64().unwrap() as usize,
                    "{id}: skipped"
                );
                assert!(!b.warnings.is_empty(), "{id}: warnings");
            }
        }
    }

    #[test]
    fn conformance_security_fixtures() {
        let data = fixture("security.json");
        for c in data["cases"].as_array().unwrap() {
            let id = c["id"].as_str().unwrap();
            match c["kind"].as_str().unwrap() {
                "utf8-limit" => {
                    let ch = c["repeatChar"].as_str().unwrap();
                    let count = c["repeatCount"].as_u64().unwrap() as usize;
                    let payload = serde_json::json!({
                        "type": "metric",
                        "title": ch.repeat(count),
                        "items": [{ "label": "X", "value": "1" }]
                    })
                    .to_string();
                    assert!(payload.len() > MAX_JSON_BYTES, "{id}: UTF-8 > 64 KiB");
                    assert!(parse_spec(&payload).is_err(), "{id}: parse_spec rejects");
                    assert!(
                        parse_partial_spec(&payload).is_err(),
                        "{id}: parse_partial_spec rejects"
                    );
                }
                "parse-reject" => {
                    assert!(parse_spec(c["raw"].as_str().unwrap()).is_err(), "{id}");
                }
                "partial-reject" => {
                    let raw = c["raw"].as_str().unwrap();
                    assert!(heal_partial_json(raw).is_none(), "{id}");
                    assert!(parse_partial_spec(raw).is_err(), "{id}");
                }
                "depth-reject" => {
                    let depth = c["depth"].as_u64().unwrap() as usize;
                    let deep = format!("{{\"type\":\"metric\",\"a\":{}1", "[".repeat(depth));
                    assert!(heal_partial_json(&deep).is_none(), "{id}");
                }
                other => panic!("unknown security fixture kind {other}"),
            }
        }
    }

    #[test]
    fn conformance_phase2_fixtures() {
        let data = fixture("phase2.json");
        for c in data["cases"].as_array().unwrap() {
            let id = c["id"].as_str().unwrap();
            let raw = serde_json::to_string(&c["input"]).unwrap();
            let parsed = parse_spec(&raw).unwrap();
            let prepared = prepare_spec(&parsed.spec).unwrap();
            let exp = &c["expected"];
            assert_eq!(prepared.block_type, exp["type"].as_str().unwrap(), "{id}");
            assert_eq!(
                prepared.skipped,
                exp["skipped"].as_u64().unwrap() as usize,
                "{id}"
            );
            if let Some(n) = exp.get("actionCount").and_then(Value::as_u64) {
                assert_eq!(prepared.actions.len(), n as usize, "{id}: actionCount");
            }
            if let Some(prompt) = exp.get("interpolatedPrompt").and_then(Value::as_str) {
                assert_eq!(
                    interpolate_template(&prepared.actions[0].prompt, &prepared.state),
                    prompt,
                    "{id}: interpolatedPrompt"
                );
            }
            match &prepared.kind {
                UiBlockKind::Group(g) => {
                    assert_eq!(g.layout, exp["layout"].as_str().unwrap(), "{id}");
                    assert_eq!(
                        g.items.len(),
                        exp["itemCount"].as_u64().unwrap() as usize,
                        "{id}"
                    );
                }
                UiBlockKind::Compare(co) => {
                    assert_eq!(
                        co.columns.len(),
                        exp["colCount"].as_u64().unwrap() as usize,
                        "{id}"
                    );
                    assert_eq!(
                        co.rows.len(),
                        exp["rowCount"].as_u64().unwrap() as usize,
                        "{id}"
                    );
                    assert_eq!(co.sortable, exp["sortable"].as_bool().unwrap(), "{id}");
                }
                _ => {}
            }
        }
    }

    #[test]
    fn extract_segments_splits_prose_and_blocks() {
        let md = "Intro line.\n\n```clanker-ui\n{\"type\":\"metric\",\"title\":\"KPI\",\"items\":[{\"label\":\"OK\",\"value\":\"99%\"}]}\n```\n\nClosing note.";
        let segs = extract_segments(md, true);
        assert_eq!(segs.len(), 3);
        assert_eq!(segs[0], TranscriptSegment::Text("Intro line.".to_owned()));
        assert!(matches!(
            segs[1],
            TranscriptSegment::UiBlock(UiBlockOutcome::Ready {
                streaming: false,
                ..
            })
        ));
        assert_eq!(segs[2], TranscriptSegment::Text("Closing note.".to_owned()));
    }
}
