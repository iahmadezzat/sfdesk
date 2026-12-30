//! The Terminal page: the person's own shell, in a pseudo-terminal.
//!
//! This is the one place where text from the window reaches a shell, because
//! typing into a shell is what the page is for. It is kept apart from
//! everything else: no other command starts a shell or writes to one, and
//! nothing a shell prints is read by the core or used by another page.
//!
//! Each terminal has four threads. One reads what the shell prints, one hands
//! it to the window, one writes what the person types, and one waits for the
//! shell to end. The reader stops while the window has a lot left to draw, so a
//! command that prints without end can't fill the memory, and Ctrl+C still
//! shows at once.

use crate::commands::{get_sf, join_err, AppState, R};
use crate::sf::SfError;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex, MutexGuard};
use std::time::Duration;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

/// How much output may wait for the window before the shell has to.
const ROOM: usize = 512 * 1024;
/// The least time between two pieces of output, so a busy command sends a few
/// big ones instead of thousands of small ones.
const FRAME: Duration = Duration::from_millis(4);
/// How long the last output may take to arrive once the shell has ended.
const LAST_WORDS: Duration = Duration::from_secs(1);
/// How long a closed terminal's shell has to end by itself.
const GRACE: Duration = Duration::from_secs(2);
/// More open terminals than anyone needs; it only stops a runaway window.
const MOST: usize = 32;

/// What a terminal tells the window.
#[derive(Debug, PartialEq)]
enum Event {
    Output(Vec<u8>),
    /// The shell ended, with its exit code when the system gave one.
    Exit(Option<u32>),
}

/// Takes an event to the window. False when the window is gone.
type Sink = Box<dyn Fn(Event) -> bool + Send>;

#[derive(Default)]
struct Flow {
    /// Printed, and not yet sent to the window.
    waiting: Vec<u8>,
    /// Sent to the window, which hasn't drawn it yet.
    unseen: usize,
    /// The reader is waiting for room.
    held: bool,
    /// There is nothing more to read.
    ended: bool,
    exit: Option<Option<u32>>,
    closed: bool,
}

#[derive(Default)]
struct Shared {
    flow: Mutex<Flow>,
    changed: Condvar,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Flow> {
        self.flow.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn update(&self, change: impl FnOnce(&mut Flow)) {
        change(&mut self.lock());
        self.changed.notify_all();
    }

    fn wait_while<'a>(
        &self,
        flow: MutexGuard<'a, Flow>,
        on: impl FnMut(&mut Flow) -> bool,
    ) -> MutexGuard<'a, Flow> {
        self.changed
            .wait_while(flow, on)
            .unwrap_or_else(|e| e.into_inner())
    }
}

type Master = Arc<Mutex<Option<Box<dyn MasterPty + Send>>>>;

/// One open terminal.
struct Session {
    shared: Arc<Shared>,
    input: mpsc::Sender<Vec<u8>>,
    /// None once the shell has ended.
    master: Master,
    killer: Box<dyn ChildKiller + Send + Sync>,
    pid: Option<u32>,
    running: Arc<AtomicBool>,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.clamp(2, 1000),
        rows: rows.clamp(1, 1000),
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn failed(e: impl std::fmt::Display) -> SfError {
    SfError::Invalid(format!("The terminal couldn't start: {e}"))
}

fn take_master(master: &Master) -> Option<Box<dyn MasterPty + Send>> {
    master.lock().unwrap_or_else(|e| e.into_inner()).take()
}

/// Starts `cmd` in a new terminal of this size.
fn start(cmd: CommandBuilder, at: PtySize, sink: Sink) -> R<Session> {
    let pair = native_pty_system().openpty(at).map_err(failed)?;
    let mut reader = pair.master.try_clone_reader().map_err(failed)?;
    let mut writer = writer(pair.master.as_ref()).map_err(failed)?;
    let mut child = pair.slave.spawn_command(cmd).map_err(failed)?;
    // The shell has its own copy. While this one is open, reading never ends.
    drop(pair.slave);

    let shared = Arc::new(Shared::default());
    let master: Master = Arc::new(Mutex::new(Some(pair.master)));
    let running = Arc::new(AtomicBool::new(true));
    let pid = child.process_id();
    let killer = child.clone_killer();

    let s = shared.clone();
    std::thread::spawn(move || {
        let mut buf = vec![0; 64 * 1024];
        loop {
            let n = match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(_) => break,
            };
            let mut flow = s.lock();
            if flow.waiting.len() + flow.unseen >= ROOM && !flow.closed {
                flow.held = true;
                flow = s.wait_while(flow, |f| f.waiting.len() + f.unseen >= ROOM && !f.closed);
                flow.held = false;
            }
            if flow.closed {
                // Windows waits for its output to be read before it lets a terminal go.
                if cfg!(windows) {
                    continue;
                }
                break;
            }
            flow.waiting.extend_from_slice(&buf[..n]);
            drop(flow);
            s.changed.notify_all();
        }
        s.update(|f| f.ended = true);
    });

    let s = shared.clone();
    std::thread::spawn(move || loop {
        let mut flow = s.wait_while(s.lock(), |f| {
            f.waiting.is_empty() && f.exit.is_none() && !f.closed
        });
        if flow.closed {
            return;
        }
        if flow.waiting.is_empty() {
            let code = flow.exit.take().flatten();
            drop(flow);
            sink(Event::Exit(code));
            return;
        }
        let out = std::mem::take(&mut flow.waiting);
        flow.unseen += out.len();
        drop(flow);
        if !sink(Event::Output(out)) {
            return s.update(|f| f.closed = true);
        }
        std::thread::sleep(FRAME);
    });

    let (input, typed) = mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        for data in typed {
            if writer
                .write_all(&data)
                .and_then(|_| writer.flush())
                .is_err()
            {
                return;
            }
        }
    });

    let (s, m, on) = (shared.clone(), master.clone(), running.clone());
    std::thread::spawn(move || {
        let code = child.wait().ok().map(|status| status.exit_code());
        on.store(false, Ordering::SeqCst);
        // On Windows this is what ends the output.
        drop(take_master(&m));
        // A program left in the background can keep the output open without
        // printing anything, so this doesn't wait for its end for ever.
        let mut flow = s.lock();
        loop {
            let (f, late) = s
                .changed
                .wait_timeout_while(flow, LAST_WORDS, |f| !f.ended && !f.closed)
                .unwrap_or_else(|e| e.into_inner());
            flow = f;
            if !late.timed_out() || !flow.held {
                break;
            }
        }
        flow.exit = Some(code);
        drop(flow);
        s.changed.notify_all();
    });

    Ok(Session {
        shared,
        input,
        master,
        killer,
        pid,
        running,
    })
}

/// What the person types goes in here.
///
/// portable-pty's own writer types a line break and an end-of-file when it
/// closes. That would run a command someone had typed but not entered, so this
/// is a plain copy of the terminal's file instead.
#[cfg(unix)]
fn writer(master: &dyn MasterPty) -> std::io::Result<Box<dyn Write + Send>> {
    use std::os::fd::BorrowedFd;
    let fd = master
        .as_raw_fd()
        .ok_or_else(|| std::io::Error::other("it has no file"))?;
    // SAFETY: `master` owns this descriptor and stays open during the call.
    let copy = unsafe { BorrowedFd::borrow_raw(fd) }.try_clone_to_owned()?;
    Ok(Box::new(std::fs::File::from(copy)))
}

#[cfg(windows)]
fn writer(master: &dyn MasterPty) -> std::io::Result<Box<dyn Write + Send>> {
    master.take_writer().map_err(std::io::Error::other)
}

impl Session {
    fn write(&self, data: Vec<u8>) {
        // It fails once the shell has ended, and then there is nobody to type to.
        let _ = self.input.send(data);
    }

    fn resize(&self, to: PtySize) {
        let master = self.master.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(m) = master.as_ref() {
            let _ = m.resize(to);
        }
    }

    fn seen(&self, bytes: usize) {
        self.shared
            .update(|f| f.unseen = f.unseen.saturating_sub(bytes));
    }

    /// Whether a command is running in the shell, so closing would stop it.
    ///
    /// Not seen: what PowerShell does itself, such as Copy-Item, for which the
    /// window looks at the cursor too. And on purpose, programs left in the
    /// background: some prompts keep one running all the time.
    fn busy(&self) -> bool {
        self.running.load(Ordering::SeqCst) && self.pid.is_some_and(|pid| self.has_job(pid))
    }

    #[cfg(unix)]
    fn has_job(&self, pid: u32) -> bool {
        self.front_group().is_some_and(|g| g as u32 != pid)
    }

    /// The process group in front: the shell's own at its prompt, otherwise the
    /// command it is running.
    #[cfg(unix)]
    fn front_group(&self) -> Option<libc::pid_t> {
        let master = self.master.lock().unwrap_or_else(|e| e.into_inner());
        master.as_ref()?.process_group_leader()
    }

    #[cfg(windows)]
    fn has_job(&self, pid: u32) -> bool {
        windows::has_child(pid)
    }

    /// Ends the shell and what runs in it, as closing a terminal window does.
    fn close(mut self) {
        self.shared.update(|f| f.closed = true);
        #[cfg(unix)]
        if self.running.load(Ordering::SeqCst) {
            for group in [self.front_group(), self.pid.map(|p| p as libc::pid_t)] {
                // 0 and 1 would be this app's own group and every process.
                if let Some(group) = group.filter(|g| *g > 1) {
                    // SAFETY: killpg only sends a signal; a group that has gone is an error we ignore.
                    unsafe { libc::killpg(group, libc::SIGHUP) };
                }
            }
        }
        // On Windows, letting go of the terminal waits for its programs to end.
        std::thread::spawn(move || {
            drop(take_master(&self.master));
            let step = Duration::from_millis(50);
            let mut left = GRACE;
            while self.running.load(Ordering::SeqCst) && !left.is_zero() {
                std::thread::sleep(step);
                left = left.saturating_sub(step);
            }
            if self.running.load(Ordering::SeqCst) {
                #[cfg(unix)]
                if let Some(pid) = self.pid.filter(|p| *p > 1) {
                    // SAFETY: the shell is still running, so this is still its id.
                    unsafe { libc::killpg(pid as libc::pid_t, libc::SIGKILL) };
                }
                let _ = self.killer.kill();
            }
        });
    }
}

#[cfg(windows)]
mod windows {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};

    /// Whether this Windows has pseudo-terminals: Windows 10 from October 2018 on.
    /// portable-pty stops the whole app when it doesn't.
    pub fn has_terminals() -> bool {
        // SAFETY: both names end in a zero, and kernel32 is always loaded.
        unsafe {
            let kernel = GetModuleHandleW(windows_sys::w!("kernel32.dll"));
            !kernel.is_null()
                && GetProcAddress(kernel, windows_sys::s!("CreatePseudoConsole")).is_some()
        }
    }

    /// Whether a process has started another that still runs.
    pub fn has_child(pid: u32) -> bool {
        // SAFETY: the snapshot is checked before it is used and closed once, and
        // the entry's size is set as the call asks.
        unsafe {
            let all = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if all == INVALID_HANDLE_VALUE {
                return false;
            }
            let mut p: PROCESSENTRY32W = std::mem::zeroed();
            p.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(all, &mut p) != 0;
            let mut found = false;
            while more && !found {
                found = p.th32ParentProcessID == pid && !is_console_host(&p.szExeFile);
                more = Process32NextW(all, &mut p) != 0;
            }
            CloseHandle(all);
            found
        }
    }

    /// Windows starts these for the terminal itself.
    fn is_console_host(name: &[u16]) -> bool {
        let end = name.iter().position(|c| *c == 0).unwrap_or(name.len());
        let name = String::from_utf16_lossy(&name[..end]).to_ascii_lowercase();
        name == "conhost.exe" || name == "openconsole.exe"
    }
}

/// The person's shell, and its name.
#[cfg(unix)]
fn shell() -> (CommandBuilder, String) {
    // Their login shell, started as a login shell, as Terminal does. An app opened
    // from the Finder has a short PATH, and this is what reads the person's own.
    let cmd = CommandBuilder::new_default_prog();
    let name = file_name(Path::new(&cmd.get_shell()));
    (cmd, name)
}

/// PowerShell 7 when it is installed, then the PowerShell that comes with Windows.
#[cfg(windows)]
fn shell() -> (CommandBuilder, String) {
    let system = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let built_in = PathBuf::from(&system).join("System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    let found = which::which("pwsh.exe")
        .ok()
        .map(|p| (p, "PowerShell"))
        .or_else(|| built_in.is_file().then_some((built_in, "PowerShell")));
    match found {
        Some((path, name)) => {
            let mut cmd = CommandBuilder::new(path);
            cmd.arg("-NoLogo");
            (cmd, name.into())
        }
        None => (
            CommandBuilder::new(PathBuf::from(system).join("System32\\cmd.exe")),
            "Command Prompt".into(),
        ),
    }
}

#[cfg(unix)]
fn file_name(p: &Path) -> String {
    p.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "shell".into())
}

/// `path` with `dir` after everything in it, unless it is there already.
fn with_dir(path: Option<&OsStr>, dir: &Path) -> Option<OsString> {
    let mut all: Vec<PathBuf> = path
        .map(|p| std::env::split_paths(p).collect())
        .unwrap_or_default();
    if all.iter().any(|p| p == dir) {
        return None;
    }
    all.push(dir.to_path_buf());
    std::env::join_paths(all).ok()
}

/// What programs in the terminal learn about it.
fn set_env(cmd: &mut CommandBuilder, sf: Option<&Path>) {
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "sfDesk");
    cmd.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
    // macOS gives apps no language, and without one zsh can't type é or عربي.
    let has_language = ["LC_ALL", "LC_CTYPE", "LANG"]
        .iter()
        .any(|k| cmd.get_env(k).is_some_and(|v| !v.is_empty()));
    if cfg!(target_os = "macos") && !has_language {
        cmd.env("LANG", "en_US.UTF-8");
    }
    // sf works here when it works in sfDesk, even if it was picked by hand.
    if let Some(dir) = sf.and_then(Path::parent) {
        if let Some(path) = with_dir(cmd.get_env("PATH"), dir) {
            cmd.env("PATH", path);
        }
    }
}

/// The open terminals, by id.
#[derive(Default)]
pub struct Terminals(Mutex<Open>);

#[derive(Default)]
struct Open {
    last: u32,
    all: HashMap<u32, Session>,
}

impl Terminals {
    fn lock(&self) -> MutexGuard<'_, Open> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Ends every shell, for when the window loads its page again and forgets them.
    pub fn close_all(&self) {
        let all: Vec<Session> = self.lock().all.drain().map(|(_, s)| s).collect();
        all.into_iter().for_each(Session::close);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    id: u32,
    /// "zsh" or "PowerShell".
    shell: String,
    /// Where it started: the folder asked for, or the home folder when that is gone.
    folder: Option<String>,
    /// The folder asked for isn't there.
    missing: bool,
    /// The build of Windows, which decides who wraps lines again when the
    /// window changes size: the window or Windows. None elsewhere.
    windows_build: Option<u32>,
}

#[cfg(windows)]
fn windows_build() -> Option<u32> {
    Some(windows_version::OsVersion::current().build)
}

#[cfg(not(windows))]
fn windows_build() -> Option<u32> {
    None
}

/// Opens a terminal with the person's shell in `folder`. What it prints comes
/// through `events` as bytes, and `{"exit": code}` when the shell ends.
#[tauri::command]
pub async fn terminal_open(
    state: State<'_, AppState>,
    terminals: State<'_, Terminals>,
    cols: u16,
    rows: u16,
    folder: Option<String>,
    events: Channel<InvokeResponseBody>,
) -> R<Opened> {
    #[cfg(windows)]
    if !windows::has_terminals() {
        return Err(SfError::Invalid(
            "The terminal needs Windows 10 version 1809 or later.".into(),
        ));
    }
    if terminals.lock().all.len() >= MOST {
        return Err(SfError::Invalid(format!(
            "{MOST} terminals are open. Close one first."
        )));
    }
    let sf = get_sf(&state).await.ok().map(|s| s.path);
    let (session, shell, folder, missing) = tauri::async_runtime::spawn_blocking(move || {
        let (mut cmd, name) = shell();
        set_env(&mut cmd, sf.as_deref());
        let asked = folder.is_some();
        let found = folder
            .map(PathBuf::from)
            .filter(|p| p.is_absolute() && p.is_dir());
        let missing = asked && found.is_none();
        let folder = found.or_else(|| {
            let home = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
            cmd.get_env(home).map(PathBuf::from)
        });
        if let Some(dir) = &folder {
            cmd.cwd(dir);
        }
        let sink: Sink = Box::new(move |e| {
            let body = match e {
                Event::Output(bytes) => InvokeResponseBody::Raw(bytes),
                Event::Exit(code) => {
                    InvokeResponseBody::Json(serde_json::json!({ "exit": code }).to_string())
                }
            };
            events.send(body).is_ok()
        });
        start(cmd, size(cols, rows), sink).map(|s| (s, name, folder, missing))
    })
    .await
    .map_err(join_err)??;
    let mut open = terminals.lock();
    open.last += 1;
    let id = open.last;
    open.all.insert(id, session);
    Ok(Opened {
        id,
        shell,
        folder: folder.map(|p| p.to_string_lossy().into_owned()),
        missing,
        windows_build: windows_build(),
    })
}

/// Text as the shell gets it. `raw` text holds one byte in each character: the
/// old way to report a mouse click, which isn't text and would break as UTF-8.
fn typed_bytes(data: String, raw: bool) -> Vec<u8> {
    if raw {
        data.chars().map(|c| c as u8).collect()
    } else {
        data.into_bytes()
    }
}

/// Types into a terminal. The window sends one piece at a time, so they stay in order.
#[tauri::command]
pub fn terminal_write(terminals: State<'_, Terminals>, id: u32, data: String, raw: bool) {
    if let Some(s) = terminals.lock().all.get(&id) {
        s.write(typed_bytes(data, raw));
    }
}

#[tauri::command]
pub fn terminal_resize(terminals: State<'_, Terminals>, id: u32, cols: u16, rows: u16) {
    if let Some(s) = terminals.lock().all.get(&id) {
        s.resize(size(cols, rows));
    }
}

/// The window has drawn this many bytes, so there is room for more.
#[tauri::command]
pub fn terminal_seen(terminals: State<'_, Terminals>, id: u32, bytes: usize) {
    if let Some(s) = terminals.lock().all.get(&id) {
        s.seen(bytes);
    }
}

/// Whether closing the terminal would stop a command.
#[tauri::command]
pub async fn terminal_busy(terminals: State<'_, Terminals>, id: u32) -> R<bool> {
    Ok(terminals.lock().all.get(&id).is_some_and(Session::busy))
}

#[tauri::command]
pub fn terminal_close(terminals: State<'_, Terminals>, id: u32) {
    let session = terminals.lock().all.remove(&id);
    if let Some(s) = session {
        s.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    /// PowerShell takes its time to start on a cold CI computer.
    const PATIENCE: Duration = Duration::from_secs(60);

    struct Screen {
        session: Option<Session>,
        events: mpsc::Receiver<Event>,
        text: String,
        bytes: usize,
        exit: Option<Option<u32>>,
        /// Tell the terminal its output was drawn, as the window does.
        draws: bool,
    }

    fn open(dir: Option<&Path>) -> Screen {
        let (mut cmd, _) = shell();
        set_env(&mut cmd, None);
        if let Some(d) = dir {
            cmd.cwd(d);
        }
        // Nothing of the person's own setup: it could print anything.
        #[cfg(unix)]
        cmd.env("SHELL", "/bin/sh");
        #[cfg(windows)]
        cmd.arg("-NoProfile");
        let (tx, events) = mpsc::channel();
        let session = start(cmd, size(80, 24), Box::new(move |e| tx.send(e).is_ok())).unwrap();
        Screen {
            session: Some(session),
            events,
            text: String::new(),
            bytes: 0,
            exit: None,
            draws: true,
        }
    }

    impl Screen {
        fn session(&self) -> &Session {
            self.session.as_ref().unwrap()
        }

        fn enter(&self, line: &str) {
            self.session().write(format!("{line}\r").into_bytes());
        }

        /// Takes one event, or false when none came in time.
        fn step(&mut self, wait: Duration) -> bool {
            match self.events.recv_timeout(wait) {
                Ok(Event::Output(b)) => {
                    let new = String::from_utf8_lossy(&b).into_owned();
                    // Windows asks where the cursor is before it starts, and the window's
                    // terminal answers.
                    if new.contains("\x1b[6n") {
                        self.session().write(b"\x1b[1;1R".to_vec());
                    }
                    self.bytes += b.len();
                    self.text.push_str(&new);
                    if self.draws {
                        self.session().seen(b.len());
                    }
                    true
                }
                Ok(Event::Exit(code)) => {
                    self.exit = Some(code);
                    true
                }
                Err(_) => false,
            }
        }

        fn until(&mut self, what: &str, done: impl Fn(&Screen) -> bool) {
            let started = Instant::now();
            while !done(self) {
                assert!(
                    started.elapsed() < PATIENCE,
                    "no {what} in: {:?}",
                    self.text
                );
                self.step(Duration::from_millis(100));
            }
        }
    }

    fn wait_for(what: &str, done: impl Fn() -> bool) {
        let started = Instant::now();
        while !done() {
            assert!(started.elapsed() < PATIENCE, "{what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// The same in sh and PowerShell, and the answer isn't in what was typed.
    fn sum(a: u32, b: u32) -> String {
        if cfg!(windows) {
            format!("echo \"sum-$({a}+{b})\"")
        } else {
            format!("echo \"sum-$(({a}+{b}))\"")
        }
    }

    #[test]
    fn runs_what_is_typed_and_says_when_the_shell_ends() {
        let mut s = open(None);
        s.enter(&sum(40, 2));
        s.until("answer", |s| s.text.contains("sum-42"));
        s.enter("exit 7");
        s.until("exit", |s| s.exit.is_some());
        assert_eq!(s.exit, Some(Some(7)));
        assert!(!s.session().busy());
        // Typing to a shell that has ended does nothing.
        s.enter("echo more");
        s.session().resize(size(100, 30));
    }

    #[test]
    fn starts_in_the_folder() {
        let dir = std::env::temp_dir().join(format!("sfdesk terminal {}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("here-it-is.txt"), "").unwrap();
        let mut s = open(Some(&dir));
        s.enter("ls");
        s.until("file", |s| s.text.contains("here-it-is.txt"));
        s.enter("exit");
        s.until("exit", |s| s.exit.is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn knows_when_a_command_is_running_and_stops_it_on_close() {
        let mut s = open(None);
        s.enter(&sum(1, 1));
        s.until("prompt", |s| s.text.contains("sum-2"));
        wait_for("busy at the prompt", || !s.session().busy());
        s.enter(if cfg!(windows) {
            "ping -n 120 127.0.0.1"
        } else {
            "sleep 120"
        });
        let started = Instant::now();
        while !s.session().busy() {
            assert!(started.elapsed() < PATIENCE, "never busy: {:?}", s.text);
            s.step(Duration::from_millis(50));
        }
        let session = s.session.take().unwrap();
        let running = session.running.clone();
        session.close();
        wait_for("the shell went on after close", || {
            !running.load(Ordering::SeqCst)
        });
    }

    #[test]
    fn waits_for_the_window_when_a_command_prints_a_lot() {
        let mut s = open(None);
        s.enter(&sum(1, 1));
        s.until("prompt", |s| s.text.contains("sum-2"));
        s.draws = false;
        let before = s.bytes;
        s.enter(if cfg!(windows) {
            "'x' * 3000000; echo \"done-$(1+1)\""
        } else {
            "head -c 3000000 /dev/zero | tr '\\0' x; echo \"done-$((1+1))\""
        });
        // It stops once the window has a lot left to draw.
        while s.step(Duration::from_secs(3)) {}
        let undrawn = s.bytes - before;
        assert!(undrawn >= ROOM / 2, "only {undrawn} came");
        assert!(undrawn <= ROOM + 128 * 1024, "{undrawn} came");
        assert!(!s.text.contains("done-2"));
        // And goes on when that is drawn.
        s.draws = true;
        s.session().seen(undrawn);
        s.until("end", |s| s.text.contains("done-2"));
        s.session.take().unwrap().close();
    }

    #[cfg(unix)]
    #[test]
    fn closing_does_not_run_what_was_typed_but_not_entered() {
        let file = std::env::temp_dir().join(format!("sfdesk-half-typed-{}", std::process::id()));
        let _ = std::fs::remove_file(&file);
        let mut s = open(None);
        s.enter(&sum(2, 3));
        s.until("prompt", |s| s.text.contains("sum-5"));
        s.session()
            .write(format!("touch {}", file.display()).into_bytes());
        s.until("typing", |s| s.text.contains("half-typed"));
        let session = s.session.take().unwrap();
        let running = session.running.clone();
        session.close();
        wait_for("the shell went on after close", || {
            !running.load(Ordering::SeqCst)
        });
        std::thread::sleep(Duration::from_millis(300));
        assert!(!file.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_program_left_in_the_background_does_not_hide_the_end() {
        let mut s = open(None);
        s.enter("nohup sleep 20 & exit 3");
        s.until("exit", |s| s.exit.is_some());
        assert_eq!(s.exit, Some(Some(3)));
    }

    #[test]
    fn closing_everything_forgets_the_terminals() {
        let all = Terminals::default();
        let mut s = open(None);
        let session = s.session.take().unwrap();
        let running = session.running.clone();
        all.lock().all.insert(1, session);
        all.close_all();
        assert!(all.lock().all.is_empty());
        wait_for("the shell went on after close", || {
            !running.load(Ordering::SeqCst)
        });
    }

    #[test]
    fn adds_the_folder_of_sf_to_the_path_once() {
        let (a, b) = (Path::new("/usr/bin"), Path::new("/opt/sf/bin"));
        let path = std::env::join_paths([a]).unwrap();
        let both = with_dir(Some(&path), b).unwrap();
        assert_eq!(both, std::env::join_paths([a, b]).unwrap());
        assert_eq!(with_dir(Some(&both), b), None);
        assert_eq!(with_dir(None, b), Some(b.as_os_str().to_owned()));
    }

    #[test]
    fn mouse_clicks_stay_single_bytes() {
        assert_eq!(typed_bytes("é".into(), false), "é".as_bytes());
        assert_eq!(
            typed_bytes("\u{1b}[M \u{98}!".into(), true),
            b"\x1b[M \x98!"
        );
    }

    #[test]
    fn a_size_is_never_empty() {
        let s = size(0, 0);
        assert_eq!((s.cols, s.rows), (2, 1));
    }
}
