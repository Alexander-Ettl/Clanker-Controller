use serde::{Deserialize, Serialize};

/// Reducer clocks are supplied by the caller as epoch milliseconds or a timestamp.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Timestamp {
    Millis(i64),
    Iso(String),
}

impl Default for Timestamp {
    fn default() -> Self {
        Self::Millis(0)
    }
}

impl Timestamp {
    pub(super) fn iso(&self) -> String {
        match self {
            Self::Iso(value) => value.clone(),
            Self::Millis(ms) => {
                let days = ms.div_euclid(86_400_000);
                let millis = ms.rem_euclid(1000);
                let seconds = ms.div_euclid(1000).rem_euclid(86_400);
                let (hour, minute, second) = (seconds / 3600, seconds / 60 % 60, seconds % 60);
                let (year, month, day) = civil_from_days(days);
                let year = if (0..=9999).contains(&year) {
                    format!("{year:04}")
                } else {
                    format!("{year:+07}")
                };
                format!("{year}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
            }
        }
    }

    pub(super) fn millis(&self) -> i64 {
        match self {
            Self::Millis(ms) => *ms,
            Self::Iso(value) => parse_iso_millis(value).unwrap_or_default(),
        }
    }
}

// Proleptic Gregorian conversion, using the same March-based 400-year cycles as the stream parser.
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let days = days + 719_468;
    let era = days.div_euclid(146_097);
    let day_of_era = days.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let march_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * march_month + 2) / 5 + 1;
    let month = (march_month + 2) % 12 + 1;
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

pub(super) fn parse_iso_millis(value: &str) -> Option<i64> {
    let (date, time) = value.split_once(['T', 't', ' ']).unwrap_or((value, ""));
    let year_len = if date.starts_with(['+', '-']) { 7 } else { 4 };
    let year: i64 = date.get(..year_len)?.parse().ok()?;
    let (month, day) = date.get(year_len..)?.strip_prefix('-')?.split_once('-')?;
    let month: i64 = month.parse().ok()?;
    let day: i64 = day.parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let year = year - i64::from(month <= 2);
    let era = year.div_euclid(400);
    let y = year.rem_euclid(400);
    let days = era * 146_097 + 365 * y + y / 4 - y / 100 + (153 * ((month + 9) % 12) + 2) / 5 + day
        - 1
        - 719_468;
    if time.is_empty() {
        return Some(days * 86_400_000);
    }
    let (time, offset) = if let Some(time) = time.strip_suffix(['Z', 'z']) {
        (time, 0)
    } else if let Some(i) = time.find(['+', '-']) {
        let zone = time.get(i + 1..)?;
        let hour: i64 = zone.get(..2)?.parse().ok()?;
        let minute: i64 = zone.get(2..)?.trim_start_matches(':').parse().ok()?;
        if hour > 23 || minute > 59 {
            return None;
        }
        let sign = if time.as_bytes()[i] == b'+' { 1 } else { -1 };
        (&time[..i], sign * (hour * 60 + minute))
    } else {
        (time, 0)
    };
    let (time, fraction) = time.split_once('.').unwrap_or((time, ""));
    let millis =
        fraction
            .bytes()
            .take(3)
            .zip([100, 10, 1])
            .try_fold(0, |sum, (digit, place)| {
                digit
                    .is_ascii_digit()
                    .then(|| sum + i64::from(digit - b'0') * place)
            })?;
    let mut time = time.split(':');
    let hour: i64 = time.next()?.parse().ok()?;
    let minute: i64 = time.next()?.parse().ok()?;
    let second: i64 = time.next().unwrap_or("0").parse().ok()?;
    if time.next().is_some()
        || !(0..=24).contains(&hour)
        || !(0..60).contains(&minute)
        || !(0..60).contains(&second)
    {
        return None;
    }
    Some(((days * 24 + hour) * 3600 + (minute - offset) * 60 + second) * 1000 + millis)
}
