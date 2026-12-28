//! Port 1717, where `sf org login web` waits for the browser to come back after
//! a sign-in. Only one sign-in can wait there at a time. When the port is taken,
//! sfDesk finds out what holds it: an earlier sf sign-in (from sfDesk, Terminal
//! or an IDE), which the person can stop from sfDesk, or some other app, which
//! sfDesk leaves alone and names.

use crate::sf::{exec, SfError};
use serde::Serialize;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::{Duration, Instant};

/// The port sf's own connected app sends the browser back to.
pub const PORT: u16 = 1717;

/// How long a sign-in that was just stopped gets to let go of the port.
const SETTLE: Duration = Duration::from_secs(3);
const LOOKUP: Duration = Duration::from_secs(10);
/// Windows PowerShell starting cold and loading its networking module can pass
/// 10 seconds on a busy machine: CI's Windows runner timed out on it twice
/// (2026-12-17, 2026-12-28). A slow answer still lets sfDesk name what holds the
/// port and stop an earlier sign-in, which a timeout doesn't.
#[cfg(windows)]
const POWERSHELL: Duration = Duration::from_secs(30);

/// What listens on the port.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Holder {
    pub pid: u32,
    /// The program, like "node" or "Visual Studio Code".
    pub app: String,
    /// An sf (or sfdx) browser sign-in that is still waiting. Only these are
    /// ever stopped by sfDesk.
    pub sign_in: bool,
}

/// The message for a taken port, with what holds it when sfDesk could tell.
pub fn busy_message(port: u16, holder: Option<&Holder>) -> String {
    match holder {
        Some(h) if h.sign_in => format!(
            "Another Salesforce sign-in is still waiting for the browser (process {}), so port {port} is taken. Only one sign-in can wait at a time.",
            h.pid
        ),
        Some(h) => format!(
            "Port {port} is taken by {app} (process {pid}). Salesforce sign-in needs that port, so quit {app} and try again.",
            app = h.app,
            pid = h.pid
        ),
        None => format!(
            "Port {port} is taken by another app. Salesforce sign-in needs that port. If a sign-in is open in Terminal or your IDE, finish or stop it, then try again."
        ),
    }
}

/// Makes sure a sign-in can wait on the port. With `stop_waiting`, an earlier
/// sf sign-in that holds it is stopped; anything else is left alone.
pub async fn make_free(stop_waiting: bool) -> Result<(), SfError> {
    if wait_free(PORT, SETTLE).await {
        return Ok(());
    }
    let holder = holder(PORT).await;
    match holder {
        Some(h) if stop_waiting && h.sign_in => {
            stop(h.pid).await;
            if wait_free(PORT, SETTLE).await {
                Ok(())
            } else {
                Err(busy_error().await)
            }
        }
        holder => Err(SfError::PortBusy { port: PORT, holder }),
    }
}

/// sf's own error when it couldn't listen on the port, for when something took
/// it after `make_free` looked.
pub fn is_busy_error(e: &SfError) -> bool {
    match e {
        SfError::Command { message, name } => {
            name.as_deref() == Some("PortInUseError")
                || message.contains("Cannot start the OAuth redirect server")
        }
        _ => false,
    }
}

/// The port is taken: says by what.
pub async fn busy_error() -> SfError {
    SfError::PortBusy {
        port: PORT,
        holder: holder(PORT).await,
    }
}

/// True while something accepts connections on the port, the same check sf makes
/// before it listens.
pub async fn busy(port: u16) -> bool {
    let addrs = [
        SocketAddr::from((Ipv4Addr::LOCALHOST, port)),
        SocketAddr::from((Ipv6Addr::LOCALHOST, port)),
    ];
    for addr in addrs {
        let connect = tokio::net::TcpStream::connect(addr);
        if let Ok(Ok(_)) = tokio::time::timeout(Duration::from_millis(500), connect).await {
            return true;
        }
    }
    false
}

/// Waits up to `limit` for the port to be free.
pub async fn wait_free(port: u16, limit: Duration) -> bool {
    let end = Instant::now() + limit;
    loop {
        if !busy(port).await {
            return true;
        }
        if Instant::now() >= end {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

/// An sf or sfdx browser sign-in, from its command line.
pub fn is_sign_in(command: &str) -> bool {
    let c = command.to_ascii_lowercase();
    [
        "org login web",
        "org:login:web",
        "auth:web:login",
        "auth web login",
    ]
    .iter()
    .any(|k| c.contains(k))
}

/// A readable name for a program: the app for something inside a macOS
/// bundle ("Visual Studio Code"), otherwise the file name without ".exe".
pub fn app_name(program: &str) -> String {
    let program = program.trim();
    if let Some(i) = program.find(".app/") {
        let bundle = &program[..i];
        let name = bundle.rsplit('/').next().unwrap_or(bundle);
        if !name.is_empty() {
            return name.to_string();
        }
    }
    let file = program.rsplit(['/', '\\']).next().unwrap_or(program);
    let file = file
        .strip_suffix(".exe")
        .or_else(|| file.strip_suffix(".EXE"))
        .unwrap_or(file);
    if file.is_empty() {
        "another app".into()
    } else {
        file.to_string()
    }
}

/// The first `pid` in `lsof -F p` output.
#[cfg_attr(windows, allow(dead_code))]
pub fn parse_lsof(out: &str) -> Option<u32> {
    out.lines()
        .find_map(|l| l.strip_prefix('p'))
        .and_then(|p| p.trim().parse().ok())
}

/// The first `pid=` in `ss -ltnp` output.
#[cfg_attr(windows, allow(dead_code))]
pub fn parse_ss(out: &str) -> Option<u32> {
    let i = out.find("pid=")?;
    let digits: String = out[i + 4..]
        .chars()
        .take_while(char::is_ascii_digit)
        .collect();
    digits.parse().ok()
}

/// The pid, program name and command line the PowerShell lookup prints, one per line.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn parse_powershell(out: &str) -> Option<(u32, String, String)> {
    let mut lines = out.lines().map(str::trim);
    let pid = lines.next()?.parse().ok()?;
    let name = lines.next().unwrap_or("").to_string();
    let command = lines.next().unwrap_or("").to_string();
    Some((pid, name, command))
}

/// What listens on the port, when this computer can tell.
pub async fn holder(port: u16) -> Option<Holder> {
    let (pid, program, command) = lookup(port).await?;
    Some(Holder {
        pid,
        app: app_name(&program),
        sign_in: is_sign_in(&command),
    })
}

/// The first of `paths` that exists.
#[cfg(unix)]
fn first(paths: &[&str]) -> Option<std::path::PathBuf> {
    paths
        .iter()
        .map(std::path::PathBuf::from)
        .find(|p| p.exists())
}

#[cfg(unix)]
async fn run(program: &std::path::Path, args: &[&str]) -> Option<String> {
    let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
    let out = exec(program, &args, None, None, LOOKUP).await.ok()?;
    Some(out.stdout)
}

#[cfg(unix)]
async fn lookup(port: u16) -> Option<(u32, String, String)> {
    let filter = format!("-iTCP:{port}");
    let mut pid = None;
    if let Some(lsof) = first(&["/usr/sbin/lsof", "/usr/bin/lsof", "/sbin/lsof", "/bin/lsof"]) {
        let out = run(&lsof, &["-nP", &filter, "-sTCP:LISTEN", "-Fp"]).await;
        pid = out.as_deref().and_then(parse_lsof);
    }
    if pid.is_none() {
        // Linux without lsof.
        if let Some(ss) = first(&["/usr/bin/ss", "/usr/sbin/ss", "/bin/ss", "/sbin/ss"]) {
            let sport = format!(":{port}");
            let out = run(&ss, &["-ltnp", "sport", "=", &sport]).await;
            pid = out.as_deref().and_then(parse_ss);
        }
    }
    let pid = pid?;
    let ps = first(&["/bin/ps", "/usr/bin/ps"])?;
    let p = pid.to_string();
    let program = run(&ps, &["-p", &p, "-o", "comm="])
        .await
        .unwrap_or_default();
    let command = run(&ps, &["-p", &p, "-o", "args="])
        .await
        .unwrap_or_default();
    Some((pid, program.trim().to_string(), command.trim().to_string()))
}

/// PowerShell, given the script as -EncodedCommand so nothing in it needs quoting.
#[cfg(windows)]
pub(crate) async fn powershell(script: &str) -> Option<String> {
    use base64::Engine;
    let utf16: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let encoded = base64::engine::general_purpose::STANDARD.encode(utf16);
    let system = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let program = std::path::PathBuf::from(system)
        .join("System32")
        .join("WindowsPowerShell")
        .join("v1.0")
        .join("powershell.exe");
    let args = [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        &encoded,
    ]
    .map(String::from);
    let out = exec(&program, &args, None, None, POWERSHELL).await.ok()?;
    Some(out.stdout)
}

#[cfg(windows)]
async fn lookup(port: u16) -> Option<(u32, String, String)> {
    let script = format!(
        "$c = Get-NetTCPConnection -LocalPort {port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1\n\
         if ($c) {{\n\
           $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $c.OwningProcess)\n\
           [string]$c.OwningProcess\n\
           [string]$p.Name\n\
           [string]$p.CommandLine\n\
         }}"
    );
    parse_powershell(&powershell(&script).await?)
}

/// Stops an earlier sign-in that holds the port: politely first, then for sure.
#[cfg(unix)]
async fn stop(pid: u32) {
    let Ok(pid) = libc::pid_t::try_from(pid) else {
        return;
    };
    // SAFETY: kill only sends a signal to one process.
    unsafe {
        libc::kill(pid, libc::SIGTERM);
    }
    if !wait_free(PORT, SETTLE).await {
        // SAFETY: as above.
        unsafe {
            libc::kill(pid, libc::SIGKILL);
        }
    }
}

#[cfg(windows)]
async fn stop(pid: u32) {
    let system = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let taskkill = std::path::PathBuf::from(system)
        .join("System32")
        .join("taskkill.exe");
    let args = [
        "/PID".to_string(),
        pid.to_string(),
        "/T".into(),
        "/F".into(),
    ];
    let _ = exec(&taskkill, &args, None, None, LOOKUP).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block_on<F: std::future::Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(f)
    }

    #[test]
    fn knows_sign_ins_from_their_command_line() {
        assert!(is_sign_in(
            "/Users/a/.local/share/sf/client/bin/node /Users/a/.local/share/sf/client/bin/run org login web --instance-url https://login.salesforce.com --alias Speakol --json"
        ));
        assert!(is_sign_in(
            r#""C:\Program Files\sf\client\bin\node.exe" "C:\Program Files\sf\client\bin\run" org login web --json"#
        ));
        assert!(is_sign_in(
            "node /usr/local/bin/sfdx force:auth:web:login -a x"
        ));
        assert!(is_sign_in("node run org:login:web"));
        assert!(!is_sign_in("node run org login jwt --username x"));
        assert!(!is_sign_in(
            "/Applications/Some Server.app/Contents/MacOS/server --port 1717"
        ));
        assert!(!is_sign_in(""));
    }

    #[test]
    fn names_the_program() {
        assert_eq!(
            app_name("/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)"),
            "Visual Studio Code"
        );
        assert_eq!(app_name("/usr/local/sf/bin/node"), "node");
        assert_eq!(app_name("node.exe"), "node");
        assert_eq!(app_name(r"C:\Tools\Server.EXE"), "Server");
        assert_eq!(app_name("node"), "node");
        assert_eq!(app_name(""), "another app");
    }

    #[test]
    fn reads_lookup_output() {
        assert_eq!(parse_lsof("p4821\nf23\n"), Some(4821));
        assert_eq!(parse_lsof(""), None);
        assert_eq!(
            parse_ss("State Recv-Q Send-Q Local Address:Port Peer Address:Port Process\nLISTEN 0 511 127.0.0.1:1717 0.0.0.0:* users:((\"node\",pid=4821,fd=20))\n"),
            Some(4821)
        );
        assert_eq!(parse_ss("State Recv-Q Send-Q\n"), None);
        assert_eq!(
            parse_powershell("4821\r\nnode.exe\r\n\"C:\\sf\\node.exe\" run org login web\r\n"),
            Some((
                4821,
                "node.exe".into(),
                "\"C:\\sf\\node.exe\" run org login web".into()
            ))
        );
        assert_eq!(
            parse_powershell("4821\r\nnode.exe\r\n"),
            Some((4821, "node.exe".into(), String::new()))
        );
        assert_eq!(parse_powershell(""), None);
    }

    #[test]
    fn says_what_holds_the_port() {
        let sign_in = Holder {
            pid: 4821,
            app: "node".into(),
            sign_in: true,
        };
        assert!(busy_message(1717, Some(&sign_in))
            .starts_with("Another Salesforce sign-in is still waiting"));
        let other = Holder {
            pid: 77,
            app: "Docker".into(),
            sign_in: false,
        };
        assert_eq!(
            busy_message(1717, Some(&other)),
            "Port 1717 is taken by Docker (process 77). Salesforce sign-in needs that port, so quit Docker and try again."
        );
        assert!(busy_message(1717, None).contains("Terminal or your IDE"));
    }

    #[test]
    fn spots_sfs_own_port_error() {
        let named = SfError::Command {
            message: "x".into(),
            name: Some("PortInUseError".into()),
        };
        let worded = SfError::Command {
            message: "Cannot start the OAuth redirect server on port 1717.".into(),
            name: None,
        };
        let other = SfError::Command {
            message: "The authentication session timed out.".into(),
            name: Some("AuthTimeoutError".into()),
        };
        assert!(is_busy_error(&named));
        assert!(is_busy_error(&worded));
        assert!(!is_busy_error(&other));
        assert!(!is_busy_error(&SfError::Cancelled));
    }

    #[test]
    fn sees_a_port_taken_and_freed() {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(block_on(busy(port)));
        drop(listener);
        assert!(block_on(wait_free(port, Duration::from_secs(2))));
    }

    /// The lookup finds this test process listening. Linux may have neither
    /// lsof nor ss, so it only has to be right there when it answers.
    #[test]
    fn finds_who_listens() {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let found = block_on(holder(port));
        if cfg!(target_os = "linux") && found.is_none() {
            return;
        }
        let h = found.expect("the lookup should find this test process");
        assert_eq!(h.pid, std::process::id());
        assert!(!h.sign_in);
    }
}
