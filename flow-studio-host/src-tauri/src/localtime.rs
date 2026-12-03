//! Shows an ISO UTC time (`2026-12-02T15:00:00.000Z`) in the user's local time zone: `15:00` today, else
//! `02/12 15:00`.

use windows::Win32::Foundation::SYSTEMTIME;
use windows::Win32::System::Time::SystemTimeToTzSpecificLocalTime;

fn parse(iso: &str) -> Option<SYSTEMTIME> {
    let num = |range: std::ops::Range<usize>| iso.get(range)?.parse::<u16>().ok();
    Some(SYSTEMTIME { wYear: num(0..4)?, wMonth: num(5..7)?, wDayOfWeek: 0, wDay: num(8..10)?, wHour: num(11..13)?, wMinute: num(14..16)?, wSecond: num(17..19).unwrap_or(0), wMilliseconds: 0 })
}

fn to_local(utc: &SYSTEMTIME) -> Option<SYSTEMTIME> {
    let mut local = SYSTEMTIME::default();
    unsafe { SystemTimeToTzSpecificLocalTime(None, utc, &mut local).ok()? };
    Some(local)
}

fn today() -> Option<SYSTEMTIME> {
    Some(unsafe { windows::Win32::System::SystemInformation::GetLocalTime() })
}

pub fn short(iso: &str) -> String {
    let Some(local) = parse(iso).and_then(|utc| to_local(&utc)) else { return iso.to_string() };
    let time = format!("{:02}:{:02}", local.wHour, local.wMinute);
    match today() {
        Some(now) if now.wYear == local.wYear && now.wMonth == local.wMonth && now.wDay == local.wDay => time,
        _ => format!("{:02}/{:02} {time}", local.wDay, local.wMonth),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_iso_times() {
        let t = parse("2026-12-02T15:04:05.000Z").unwrap();
        assert_eq!((t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond), (2026, 12, 2, 15, 4, 5));
        assert!(parse("soon").is_none());
        assert_eq!(short("soon"), "soon");
        assert!(short("2026-12-02T15:04:05.000Z").contains(':'));
    }
}
