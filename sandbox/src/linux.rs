//! Starts the program with Bubblewrap, in an almost empty copy of the system, and waits for it.
//!
//! Bubblewrap gives it new "namespaces": it sees no files, programs or network but its own. What is left is the kernel, so a
//! filter then refuses the calls that a model has no use for. Bubblewrap can't check itself, so it starts this launcher once
//! more. That looks whether the sandbox and the filter are really there, and becomes the program.

use std::ffi::{OsStr, OsString, c_int};
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::time::{Duration, Instant};

use crate::Request;
use crate::unix::{absolute, close_inherited_files, real};

/// The first argument of the launcher that Bubblewrap starts.
pub const INSIDE: &str = "--inside";

/// Never looked for in PATH, because anything could be there.
const BUBBLEWRAP: &str = "/usr/bin/bwrap";
const LAUNCHER: &str = "/patina-sandbox";
const REPORT: &str = "Update Patina, or report it at https://github.com/nabeel-w/Patina/issues.";

const KINDS: [&str; 6] = ["user", "mnt", "pid", "net", "ipc", "uts"];
/// The launcher inside writes here how it went.
const ANSWER: c_int = 3;
/// Bubblewrap reads the filter here.
const FILTER: c_int = 4;
/// Long enough for a busy computer. It usually takes less than a millisecond.
const PATIENCE: Duration = Duration::from_secs(10);
const READY: &str = "ready";

unsafe extern "C" {
    fn dup2(from: c_int, to: c_int) -> c_int;
    fn fcntl(file: c_int, command: c_int, ...) -> c_int;
}

/// The exit code of the program, or why it was not started.
pub fn run(request: &Request) -> Result<u32, String> {
    close_inherited_files()?;
    if !Path::new(BUBBLEWRAP).exists() {
        return Err(format!(
            "Patina needs Bubblewrap on Linux, and {BUBBLEWRAP} is missing. Install the package \"bubblewrap\", for example \
             with \"sudo apt install bubblewrap\", then try again."
        ));
    }
    let mut command = Command::new(BUBBLEWRAP);
    command.args(options(request)?);
    let (mut answer, answers) =
        std::io::pipe().map_err(|error| format!("A pipe can't be made: {error}. {REPORT}"))?;
    let (filter_end, mut filter_file) =
        std::io::pipe().map_err(|error| format!("A pipe can't be made: {error}. {REPORT}"))?;
    // Far less than a pipe holds, so this doesn't wait for a reader.
    filter_file
        .write_all(&filter())
        .map_err(|error| format!("The filter can't be given to Bubblewrap: {error}. {REPORT}"))?;
    drop(filter_file);
    let ends = [
        (answers.as_raw_fd(), ANSWER),
        (filter_end.as_raw_fd(), FILTER),
    ];
    // SAFETY: only makes system calls, which is allowed here.
    unsafe {
        command.pre_exec(move || {
            const F_DUPFD_CLOEXEC: c_int = 1030;
            // Out of the way first, because one could have the number that the other needs.
            let mut spare = [0; 2];
            for (spare, (from, _)) in spare.iter_mut().zip(ends) {
                *spare = fcntl(from, F_DUPFD_CLOEXEC, 10);
            }
            for (spare, (_, to)) in spare.iter().zip(ends) {
                // Unlike the original, this copy stays open in Bubblewrap.
                if dup2(*spare, to) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
            }
            Ok(())
        });
    }
    let status = command.status().map_err(|error| {
        format!("{BUBBLEWRAP} can't be started: {error}. Install Bubblewrap again, then retry.")
    })?;
    drop(answers);
    let mut text = String::new();
    // Everything that could write has ended.
    let _ = answer.read_to_string(&mut text);
    match text.as_str() {
        READY => Ok(status
            .code()
            .unwrap_or_else(|| 128 + status.signal().unwrap_or(0)) as u32),
        "" => Err(refused_by_system()),
        problem => Err(problem.trim_start_matches(READY).into()),
    }
}

/// Bubblewrap has already said what went wrong.
fn refused_by_system() -> String {
    let restricted =
        std::fs::read_to_string("/proc/sys/kernel/apparmor_restrict_unprivileged_userns")
            .is_ok_and(|it| it.trim() == "1");
    if restricted && let Some(script) = script_for_ubuntu() {
        return format!(
            "Ubuntu doesn't let Patina make a sandbox until an administrator allows it, once. Run \"sudo sh '{}'\", then \
             try again. More about it is in https://github.com/nabeel-w/Patina/blob/main/docs/installing.md#linux.",
            script.display()
        );
    }
    format!(
        "Bubblewrap can't make a sandbox here. That also happens inside most containers. Run Patina on Linux itself. {REPORT}"
    )
}

/// Beside the launcher in a package, and in `sandbox` in a source checkout, where the launcher is in `target/release`.
fn script_for_ubuntu() -> Option<PathBuf> {
    let launcher = std::env::current_exe().ok()?;
    launcher
        .ancestors()
        .skip(1)
        .take(3)
        .map(|it| it.join("allow-on-ubuntu.sh"))
        .find(|it| it.exists())
}

/// What Bubblewrap is asked to do.
fn options(request: &Request) -> Result<Vec<OsString>, String> {
    let mut options: Vec<OsString> = Vec::new();
    let mut add = |more: &[&OsStr]| options.extend(more.iter().map(|it| it.to_os_string()));
    for option in [
        "--unshare-user",
        "--unshare-pid",
        "--unshare-net",
        "--unshare-ipc",
        "--unshare-uts",
        "--unshare-cgroup-try",
        "--die-with-parent",
        "--new-session",
    ] {
        add(&[option.as_ref()]);
    }
    add(&["--cap-drop".as_ref(), "ALL".as_ref()]);
    // Bubblewrap keeps a process of its own in the sandbox, whose memory the program can change. So it needs the filter too,
    // which it gets in this way.
    add(&["--seccomp".as_ref(), FILTER.to_string().as_ref()]);

    // The system's libraries. On most systems the short names are links.
    for folder in ["/usr/lib", "/usr/lib64", "/lib", "/lib64"] {
        let path = Path::new(folder);
        if let Ok(target) = path.read_link() {
            add(&["--symlink".as_ref(), target.as_os_str(), path.as_os_str()]);
        } else if path.is_dir() {
            add(&["--ro-bind".as_ref(), path.as_os_str(), path.as_os_str()]);
        }
    }
    let list = OsStr::new("/etc/ld.so.cache"); // Where the libraries are.
    add(&["--ro-bind-try".as_ref(), list, list]);
    add(&["--proc".as_ref(), "/proc".as_ref()]);
    // Not the whole of /dev, because a model could fill memory through /dev/shm and /dev/zero that nobody would count.
    for device in ["/dev/null", "/dev/random", "/dev/urandom"] {
        add(&["--dev-bind".as_ref(), device.as_ref(), device.as_ref()]);
    }

    let this = std::env::current_exe()
        .map_err(|error| format!("The launcher can't find itself: {error}. {REPORT}"))?;
    add(&["--ro-bind".as_ref(), this.as_os_str(), LAUNCHER.as_ref()]);
    let readable = request.readable.iter().map(|path| (path, "--ro-bind"));
    let writable = request.writable.iter().map(|path| (path, "--bind"));
    for (path, how) in readable.chain(writable) {
        let (from, given) = (real(path)?, absolute(path)?);
        add(&[how.as_ref(), from.as_os_str(), given.as_os_str()]);
        if from != given {
            add(&[how.as_ref(), from.as_os_str(), from.as_os_str()]);
        }
    }
    // The rest is an empty folder in memory. Nothing may be written there either.
    add(&["--remount-ro".as_ref(), "/".as_ref()]);
    if let Ok(here) = std::env::current_dir()
        && request
            .writable
            .iter()
            .any(|it| real(it).is_ok_and(|it| it == here))
    {
        add(&["--chdir".as_ref(), here.as_os_str()]);
    } else {
        add(&["--chdir".as_ref(), "/".as_ref()]);
    }

    add(&["--".as_ref(), LAUNCHER.as_ref(), INSIDE.as_ref()]);
    for kind in KINDS {
        add(&[namespace(kind)?.as_os_str()]);
    }
    let program = absolute(&request.program)?;
    real(&program)?;
    add(&[program.as_os_str()]);
    options.extend(request.arguments.iter().cloned());
    Ok(options)
}

fn namespace(kind: &str) -> Result<OsString, String> {
    std::fs::read_link(format!("/proc/self/ns/{kind}"))
        .map(Into::into)
        .map_err(|error| {
            format!("Linux doesn't say which {kind} namespace this is: {error}. {REPORT}")
        })
}

/// Runs inside Bubblewrap. Gets the namespaces outside, then the program and its arguments. Only returns if that failed.
pub fn inside(arguments: &[OsString]) -> ExitCode {
    let problem = become_program(arguments);
    // SAFETY: the launcher outside opened it for this, and nothing else here uses it.
    let mut answer = unsafe { std::fs::File::from_raw_fd(ANSWER) };
    let _ = answer.write_all(problem.as_bytes());
    ExitCode::from(crate::REFUSED)
}

fn become_program(arguments: &[OsString]) -> String {
    const F_SETFD: c_int = 2;
    const FD_CLOEXEC: c_int = 1;
    let Some((outside, [program, arguments @ ..])) = arguments.split_at_checked(KINDS.len()) else {
        return format!("The launcher was started in the wrong way. {REPORT}");
    };
    for (kind, outside) in KINDS.iter().zip(outside) {
        match namespace(kind) {
            Ok(here) if here != *outside => {}
            Ok(_) => return format!("Bubblewrap did not make a new {kind} namespace. {REPORT}"),
            Err(problem) => return problem,
        }
    }
    // Bubblewrap turns it on for its own process at the same time as it starts this one, so that one may be a moment behind.
    let start = Instant::now();
    while !(has_filter("self") && has_filter("1")) {
        if start.elapsed() > PATIENCE {
            return format!("Bubblewrap did not turn on the filter for system calls. {REPORT}");
        }
        std::thread::sleep(Duration::from_millis(1));
    }
    // SAFETY: the launcher outside opened it. The program must not get it.
    if unsafe { fcntl(ANSWER, F_SETFD, FD_CLOEXEC) } < 0 {
        return format!("The launcher was started in the wrong way. {REPORT}");
    }
    // SAFETY: as above. It is not closed here, because a failure below is reported through it.
    let mut answer = std::mem::ManuallyDrop::new(unsafe { std::fs::File::from_raw_fd(ANSWER) });
    if let Err(error) = answer.write_all(READY.as_bytes()) {
        return format!("The launcher can't answer: {error}. {REPORT}");
    }
    let error = Command::new(program).args(arguments).exec();
    // This follows "ready", so together they are no longer the word that means it worked.
    format!("The program could not be started: {error}. Build Patina again, then retry.")
}

fn has_filter(process: &str) -> bool {
    std::fs::read_to_string(format!("/proc/{process}/status"))
        .is_ok_and(|status| status.lines().any(|line| line == "Seccomp:\t2"))
}

/// One step of the filter, a "struct sock_filter" from linux/filter.h.
struct Step {
    code: u16,
    if_true: u8,
    if_false: u8,
    value: u32,
}

const EPERM: u32 = 1;
const ENOSYS: u32 = 38;

/// Refused with "not permitted". Most of them need rights that the program doesn't have anyway, but each is also a way into the
/// kernel, where a fault could let a model out. The numbers are from asm/unistd_64.h.
#[rustfmt::skip]
const REFUSED_CALLS: [u32; 52] = [
    // Copies of the program. Threads are allowed, below.
    57, 58, // fork, vfork
    // The network, and talking to other programs. Inside, the program has a network card to itself.
    41, 53, // socket, socketpair
    // Memory that isn't counted as the program's own once it lets go of it.
    29, 64, 68, 240, 319, 447, // shmget, semget, msgget, mq_open, memfd_create, memfd_secret
    278, 275, 276, 206, // vmsplice, splice, tee, io_setup
    // Looking into other programs.
    101, 310, 311, 438, // ptrace, process_vm_readv, process_vm_writev, pidfd_getfd
    // Other sandboxes and disks.
    272, 308, 161, 155, 165, 166, // unshare, setns, chroot, pivot_root, mount, umount2
    428, 429, 430, 431, 432, 433, 442, // open_tree, move_mount, fsopen, fsconfig, fsmount, fspick, mount_setattr
    303, 304, 300, // name_to_handle_at, open_by_handle_at, fanotify_init
    // Large parts of the kernel that have had many faults.
    321, 298, 323, 425, 426, 427, // bpf, perf_event_open, userfaultfd, io_uring_setup, io_uring_enter, io_uring_register
    248, 249, 250, // add_key, request_key, keyctl
    // The computer itself.
    175, 313, 176, 246, 320, 167, 169, 163, 179, // init_module, finit_module, delete_module, kexec_load, kexec_file_load, swapon, reboot, acct, quotactl
];

/// As the kernel reads it. Every program that this one starts or becomes keeps it, and nothing can take it off.
fn filter() -> Vec<u8> {
    const LOAD: u16 = 0x20; // BPF_LD | BPF_W | BPF_ABS
    const EQUALS: u16 = 0x15; // BPF_JMP | BPF_JEQ | BPF_K
    const HAS_BIT: u16 = 0x45; // BPF_JMP | BPF_JSET | BPF_K
    const RETURN: u16 = 0x06; // BPF_RET | BPF_K
    const ALLOW: u32 = 0x7fff_0000; // From linux/seccomp.h, like the next two.
    const REFUSE: u32 = 0x0005_0000;
    const KILL: u32 = 0x8000_0000;
    // Places in "struct seccomp_data".
    const NUMBER: u32 = 0;
    const MACHINE: u32 = 4;
    const fn argument(index: u32) -> u32 {
        16 + 8 * index // Its lower half, which holds every flag used here.
    }
    const X86_64: u32 = 0xc000_003e;
    const OTHER_NUMBERS: u32 = 0x4000_0000; // The same calls once more, with other numbers ("x32").
    const MMAP: u32 = 9;
    const CLONE: u32 = 56;
    const SENDFILE: u32 = 40;
    const CLONE3: u32 = 435;
    const PRCTL: u32 = 157;
    const PR_SET_DUMPABLE: u32 = 4;
    const CLONE_THREAD: u32 = 0x0001_0000;
    const MAP_SHARED: u32 = 0x01;
    const MAP_ANONYMOUS: u32 = 0x20;

    let step = |code, value, if_true, if_false| Step {
        code,
        if_true,
        if_false,
        value,
    };
    let load = |place| step(LOAD, place, 0, 0);
    let give = |answer| step(RETURN, answer, 0, 0);
    let mut steps = vec![
        load(MACHINE),
        step(EQUALS, X86_64, 1, 0),
        give(KILL),
        load(NUMBER),
        step(HAS_BIT, OTHER_NUMBERS, 0, 1),
        give(KILL),
    ];
    for call in REFUSED_CALLS {
        steps.extend([step(EQUALS, call, 0, 1), give(REFUSE | EPERM)]);
    }
    steps.extend([
        // A filter can't see its flags. The C library then uses the older clone.
        step(EQUALS, CLONE3, 0, 1),
        give(REFUSE | ENOSYS),
        // It can keep parts of a file in a pipe. .NET copies in another way when it is missing.
        step(EQUALS, SENDFILE, 0, 1),
        give(REFUSE | ENOSYS),
        // Only new threads.
        step(EQUALS, CLONE, 0, 4),
        load(argument(0)),
        step(HAS_BIT, CLONE_THREAD, 1, 0),
        give(REFUSE | EPERM),
        give(ALLOW),
        // Its memory can only be looked up while it doesn't hide itself, on a system that hides programs from each other.
        step(EQUALS, PRCTL, 0, 4),
        load(argument(0)),
        step(EQUALS, PR_SET_DUMPABLE, 0, 1),
        give(REFUSE | EPERM),
        give(ALLOW),
        // Memory to share, with no file behind it. The program could fill it and let go, and it wouldn't be counted.
        step(EQUALS, MMAP, 0, 5),
        load(argument(3)),
        step(HAS_BIT, MAP_ANONYMOUS, 0, 3),
        step(HAS_BIT, MAP_SHARED, 0, 2),
        give(REFUSE | EPERM),
        give(ALLOW),
        give(ALLOW),
    ]);
    let bytes = |it: Step| {
        [
            &it.code.to_ne_bytes()[..],
            &[it.if_true, it.if_false],
            &it.value.to_ne_bytes(),
        ]
        .concat()
    };
    steps.into_iter().flat_map(bytes).collect()
}

#[cfg(not(target_arch = "x86_64"))]
compile_error!("The filter has the numbers of x86-64 only.");
