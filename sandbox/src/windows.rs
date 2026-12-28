//! Starts the program in an AppContainer of its own, and waits for it.
//!
//! An AppContainer can open only what names it, or what is open to every one of them. This one leaves that group as well
//! (a "less privileged" AppContainer). What is left is what Windows opens even to those: its own files, and the programs
//! installed for everyone in "Program Files". The registry isn't, and mustn't be, because people keep keys there.

use std::ffi::{OsStr, OsString, c_void};
use std::hash::{BuildHasher, Hasher, RandomState};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_SUCCESS, GetLastError, HANDLE, HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE,
    LocalFree, SetHandleInformation, WAIT_ABANDONED, WAIT_OBJECT_0,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, EXPLICIT_ACCESS_W, GRANT_ACCESS, GetNamedSecurityInfoW,
    GetSecurityInfo, NO_MULTIPLE_TRUSTEE, REVOKE_ACCESS, SE_FILE_OBJECT, SE_WINDOW_OBJECT,
    SetEntriesInAclW, SetNamedSecurityInfoW, SetSecurityInfo, TRUSTEE_IS_SID, TRUSTEE_IS_UNKNOWN,
    TRUSTEE_W,
};
use windows_sys::Win32::Security::Isolation::{
    CreateAppContainerProfile, DeleteAppContainerProfile, GetAppContainerFolderPath,
};
use windows_sys::Win32::Security::{
    ACCESS_ALLOWED_ACE, ACL, CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION,
    DeriveCapabilitySidsFromName, EqualSid, GetAce, GetTokenInformation, OBJECT_INHERIT_ACE, PSID,
    SECURITY_CAPABILITIES, SID_AND_ATTRIBUTES, TOKEN_APPCONTAINER_INFORMATION, TOKEN_QUERY,
    TokenAppContainerSid,
};
use windows_sys::Win32::Storage::FileSystem::{
    DELETE, FILE_GENERIC_EXECUTE, FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_READ_ATTRIBUTES,
    SYNCHRONIZE,
};
use windows_sys::Win32::System::Com::CoTaskMemFree;
use windows_sys::Win32::System::Console::{
    GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
};
use windows_sys::Win32::System::Diagnostics::Debug::{
    SEM_FAILCRITICALERRORS, SEM_NOGPFAULTERRORBOX, SetErrorMode,
};
use windows_sys::Win32::System::JobObjects::{
    CreateJobObjectW, JOB_OBJECT_LIMIT_ACTIVE_PROCESS, JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_BASIC_UI_RESTRICTIONS,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectBasicUIRestrictions,
    JobObjectExtendedLimitInformation, SetInformationJobObject,
};
use windows_sys::Win32::System::StationsAndDesktops::{
    GetProcessWindowStation, GetThreadDesktop, GetUserObjectInformationW, UOI_FLAGS,
    USEROBJECTFLAGS,
};
use windows_sys::Win32::System::SystemServices::SE_GROUP_ENABLED;
use windows_sys::Win32::System::Threading::{
    CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT, CreateMutexW, CreateProcessW, DETACHED_PROCESS,
    DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT, GetCurrentThreadId,
    GetExitCodeProcess, INFINITE, InitializeProcThreadAttributeList, OpenProcessToken,
    PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY,
    PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
    PROC_THREAD_ATTRIBUTE_JOB_LIST, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
    PROCESS_INFORMATION, ReleaseMutex, ResumeThread, STARTF_USESTDHANDLES, STARTUPINFOEXW,
    TerminateProcess, UpdateProcThreadAttribute, WaitForSingleObject,
};

use crate::Request;

const REPORT: &str = "A Windows update may have changed how sandboxes work. Update Patina, or report it at \
     https://github.com/nabeel-w/Patina/issues.";

/// Lets a run read Patina's own program folders. They are the same for every run, and changing who may read thousands of
/// files takes a while, so that permission stays. Everything else is for one run only.
const PROGRAM_FILES: &str = "patinaProgramFiles";

const READ: u32 = FILE_GENERIC_READ | FILE_GENERIC_EXECUTE;
/// Without the right to run or load anything from here, because the program could have written it.
const WRITE: u32 = FILE_GENERIC_READ | FILE_GENERIC_WRITE | DELETE;

/// The exit code of the program, or why it was not started.
pub fn run(request: &Request) -> Result<u32, String> {
    // SAFETY: only changes what happens after a crash. The program starts with the same setting.
    unsafe { SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX) };
    let container = Container::new()?;
    let program_files = capability(PROGRAM_FILES)?;

    // Dropped at the end, which takes the permissions away again.
    let mut granted = Vec::new();
    for path in &request.readable {
        let path = real(path)?;
        if path.is_dir() {
            open_program_files(&path, program_files)?;
        } else {
            granted.push(Grant::new(path, container.sid, READ)?);
        }
    }
    for path in &request.writable {
        granted.push(Grant::new(real(path)?, container.sid, WRITE)?);
    }
    let _screen = hidden_screen().map(|it| ScreenGrant::new(it, container.sid));
    start(request, container.sid, program_files)
}

/// Does nothing if it was done before.
fn open_program_files(folder: &Path, sid: PSID) -> Result<(), String> {
    if allows(folder, sid)? {
        return Ok(());
    }
    // Two first builds at once would get in each other's way here.
    let _turn = Turn::wait()?;
    if allows(folder, sid)? {
        return Ok(());
    }
    // .NET looks whether the folder above exists. This shows that, but not what is in it.
    if let Some(parent) = folder.parent() {
        change(parent, sid, Some(FILE_READ_ATTRIBUTES | SYNCHRONIZE), false)?;
    }
    // Last, because Windows changes everything in the folder first and then the folder itself. So a run that is stopped here
    // leaves it without the entry, and the next one does it again.
    change(folder, sid, Some(READ), true)
}

/// Lets one launcher at a time change permissions, because each reads a list, adds to it and writes it back. Windows ends the
/// turn of one that is stopped. A launcher that has the turn can take it again.
struct Turn(HANDLE);

impl Turn {
    fn wait() -> Result<Self, String> {
        // SAFETY: the name ends with a zero, and the handle is used only if there is one.
        unsafe {
            let lock = CreateMutexW(null(), 0, wide("Local\\patina-permissions").as_ptr());
            if lock.is_null() {
                return Err(failed("wait for another build"));
            }
            match WaitForSingleObject(lock, 60_000) {
                WAIT_OBJECT_0 | WAIT_ABANDONED => Ok(Self(lock)),
                _ => {
                    CloseHandle(lock);
                    Err("Another build is still changing the permissions of Patina's folder. Try again in a minute.".into())
                }
            }
        }
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        // SAFETY: this program has the turn, and doesn't use the handle again.
        unsafe {
            ReleaseMutex(self.0);
            CloseHandle(self.0);
        }
    }
}

fn random() -> u64 {
    RandomState::new().build_hasher().finish()
}

/// An AppContainer for one run, so that two runs can't reach each other. Windows needs a profile for it: an entry in the
/// registry and an empty folder, both deleted at the end.
struct Container {
    name: Vec<u16>,
    sid: PSID,
}

impl Container {
    fn new() -> Result<Self, String> {
        let name = wide(format!("patina-{:016x}{:016x}", random(), random()));
        let title = wide("Patina, for one build");
        let mut sid = null_mut();
        // SAFETY: each text ends with a zero, and the result is only used if the call worked.
        let result = unsafe {
            CreateAppContainerProfile(
                name.as_ptr(),
                title.as_ptr(),
                title.as_ptr(),
                null(),
                0,
                &mut sid,
            )
        };
        if result < 0 || sid.is_null() {
            return Err(format!(
                "Windows can't make an AppContainer (0x{result:08X}). {REPORT}"
            ));
        }
        let made = Self { name, sid };
        made.delete_folder()?;
        Ok(made)
    }

    /// Windows lets the program write to a folder of the profile. It may write only where it was told to.
    fn delete_folder(&self) -> Result<(), String> {
        let (mut text, mut path) = (null_mut(), null_mut());
        // SAFETY: each call gives a text that ends with a zero, which is copied before it is freed.
        let folder = unsafe {
            if ConvertSidToStringSidW(self.sid, &mut text) == 0 {
                return Err(failed("name the sandbox"));
            }
            let result = GetAppContainerFolderPath(text, &mut path);
            LocalFree(text.cast());
            if result < 0 || path.is_null() {
                return Err(format!(
                    "Windows can't find the sandbox's folder (0x{result:08X}). {REPORT}"
                ));
            }
            let length = (0..).take_while(|&index| *path.add(index) != 0).count();
            let folder = PathBuf::from(OsString::from_wide(std::slice::from_raw_parts(
                path, length,
            )));
            CoTaskMemFree(path.cast());
            folder
        };
        // It gives the folder "AC" inside the one with our name. Anything else would be somebody's files.
        let ours = folder
            .parent()
            .filter(|it| it.file_name().is_some_and(|name| wide(name) == self.name));
        let problem = match ours {
            Some(ours) => match std::fs::remove_dir_all(ours) {
                Ok(()) => return Ok(()),
                Err(error) => error.to_string(),
            },
            None => "it has another name".into(),
        };
        Err(format!(
            "The sandbox's own folder {} can't be deleted: {problem}. {REPORT}",
            folder.display()
        ))
    }
}

impl Drop for Container {
    fn drop(&mut self) {
        // SAFETY: the name ends with a zero. If this fails, an empty folder is left that nothing uses.
        unsafe { DeleteAppContainerProfile(self.name.as_ptr()) };
    }
}

fn capability(name: &str) -> Result<PSID, String> {
    let (mut groups, mut group_count, mut sids, mut count) = (null_mut(), 0, null_mut(), 0);
    // SAFETY: every pointer is to a variable that outlives the call. The lists are small and never freed, because this
    // program ends soon.
    let worked = unsafe {
        DeriveCapabilitySidsFromName(
            wide(name).as_ptr(),
            &mut groups,
            &mut group_count,
            &mut sids,
            &mut count,
        )
    };
    if worked == 0 || count == 0 {
        return Err(failed("make a permission for the sandbox"));
    }
    // SAFETY: the list has at least one entry.
    Ok(unsafe { *sids })
}

/// A permission that lasts as long as this.
struct Grant {
    path: PathBuf,
    sid: PSID,
}

impl Grant {
    fn new(path: PathBuf, sid: PSID, rights: u32) -> Result<Self, String> {
        let inherit = path.is_dir();
        change(&path, sid, Some(rights), inherit)?;
        Ok(Self { path, sid })
    }
}

impl Drop for Grant {
    fn drop(&mut self) {
        // Windows doesn't let the program put a link here to a folder that it can't write to. If one is here all the same,
        // following it would change somebody else's files.
        let linked = std::fs::symlink_metadata(&self.path).is_ok_and(|it| it.is_symlink());
        if !linked {
            // The program may have deleted it. A permission that is left over names an AppContainer that never runs again.
            let _ = change(&self.path, self.sid, None, self.path.is_dir());
        }
    }
}

/// PicoGK loads Windows' screen library, although it draws nothing here. Inside a container that library needs to see these
/// two, or Windows stops the program before it starts. Elsewhere it doesn't.
type Screen = [(HANDLE, u32); 2];

/// None if somebody is looking at it, because then the program must not get near it.
fn hidden_screen() -> Option<Screen> {
    const WINSTA_READATTRIBUTES: u32 = 0x2; // From winuser.h, like the next two.
    const DESKTOP_READOBJECTS: u32 = 0x1;
    const WSF_VISIBLE: u32 = 0x1;
    let mut flags = USEROBJECTFLAGS::default();
    // SAFETY: Windows is told the size of the flags. It owns both handles, which are never closed.
    unsafe {
        let station = GetProcessWindowStation();
        let known = GetUserObjectInformationW(
            station,
            UOI_FLAGS,
            (&raw mut flags).cast(),
            size_of::<USEROBJECTFLAGS>() as u32,
            null_mut(),
        );
        let desktop = GetThreadDesktop(GetCurrentThreadId());
        (known != 0 && flags.dwFlags & WSF_VISIBLE == 0).then_some([
            (station, WINSTA_READATTRIBUTES),
            (desktop, DESKTOP_READOBJECTS),
        ])
    }
}

/// The right to see that there is a screen, for as long as this. If Windows refuses, the program may still start.
struct ScreenGrant {
    screen: Screen,
    sid: PSID,
}

impl ScreenGrant {
    fn new(screen: Screen, sid: PSID) -> Self {
        for (handle, rights) in screen {
            change_screen(handle, sid, Some(rights));
        }
        Self { screen, sid }
    }
}

impl Drop for ScreenGrant {
    fn drop(&mut self) {
        for (handle, _) in self.screen {
            change_screen(handle, self.sid, None);
        }
    }
}

fn change_screen(handle: HANDLE, sid: PSID, rights: Option<u32>) {
    let Ok(_turn) = Turn::wait() else { return };
    let (mut old, mut owner, mut new) = (null_mut(), null_mut(), null_mut());
    let entry = entry(sid, rights, false);
    // SAFETY: every pointer is to a variable that outlives the calls. Both lists are Windows' own memory, freed once.
    unsafe {
        let kind = DACL_SECURITY_INFORMATION;
        if GetSecurityInfo(
            handle,
            SE_WINDOW_OBJECT,
            kind,
            null_mut(),
            null_mut(),
            &mut old,
            null_mut(),
            &mut owner,
        ) != ERROR_SUCCESS
        {
            return;
        }
        // Without a list everyone may already see it, and a list with only our entry would shut them out.
        if !old.is_null() && SetEntriesInAclW(1, &entry, old, &mut new) == ERROR_SUCCESS {
            SetSecurityInfo(
                handle,
                SE_WINDOW_OBJECT,
                kind,
                null_mut(),
                null_mut(),
                new,
                null(),
            );
            LocalFree(new.cast());
        }
        LocalFree(owner);
    }
}

/// The access list of a file or folder. The second value owns the memory of the first.
fn access_list(path: &Path) -> Result<(*mut ACL, *mut c_void), String> {
    let (mut list, mut owner) = (null_mut(), null_mut());
    // SAFETY: the path ends with a zero, and the other pointers are to variables that outlive the call.
    let result = unsafe {
        GetNamedSecurityInfoW(
            wide(path).as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            &mut list,
            null_mut(),
            &mut owner,
        )
    };
    if result != ERROR_SUCCESS {
        return Err(cannot_change(path, result));
    }
    Ok((list, owner))
}

/// Whether the folder already lets this in, with the same rights for what is inside it.
fn allows(folder: &Path, sid: PSID) -> Result<bool, String> {
    let (list, owner) = access_list(folder)?;
    let mut found = false;
    if !list.is_null() {
        // SAFETY: Windows made the list, and says how many entries it has. Only entries of the allowed kind (0) are read
        // as one.
        unsafe {
            for index in 0..(*list).AceCount as u32 {
                let mut entry = null_mut();
                if GetAce(list, index, &mut entry) == 0 {
                    continue;
                }
                let entry = entry as *mut ACCESS_ALLOWED_ACE;
                let inherited = (OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE) as u8;
                found |= (*entry).Header.AceType == 0
                    && (*entry).Header.AceFlags & inherited == inherited
                    && (*entry).Mask & READ == READ
                    && EqualSid(&raw mut (*entry).SidStart as PSID, sid) != 0;
            }
        }
    }
    // SAFETY: Windows allocated it for us, and nothing uses it after this.
    unsafe { LocalFree(owner) };
    Ok(found)
}

/// Gives these rights, with `inherit` also to everything in the folder. None takes them away.
fn change(path: &Path, sid: PSID, rights: Option<u32>, inherit: bool) -> Result<(), String> {
    let _turn = Turn::wait()?;
    let (old, owner) = access_list(path)?;
    if old.is_null() {
        // Then everyone may do everything. A list with only our entry would shut everyone else out.
        // SAFETY: Windows allocated it for us, and nothing uses it after this.
        unsafe { LocalFree(owner) };
        return Err(format!(
            "{} has no list of who may use it. Set its permissions in Explorer, under Properties, Security, then try again.",
            path.display()
        ));
    }
    let entry = entry(sid, rights, inherit);
    let mut new = null_mut();
    // SAFETY: the entry, the old list and the path outlive both calls. Both lists are Windows' own memory, freed once.
    let result = unsafe {
        let mut result = SetEntriesInAclW(1, &entry, old, &mut new);
        if result == ERROR_SUCCESS {
            result = SetNamedSecurityInfoW(
                wide(path).as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                new,
                null(),
            );
            LocalFree(new.cast());
        }
        LocalFree(owner);
        result
    };
    if result != ERROR_SUCCESS {
        return Err(cannot_change(path, result));
    }
    Ok(())
}

fn entry(sid: PSID, rights: Option<u32>, inherit: bool) -> EXPLICIT_ACCESS_W {
    EXPLICIT_ACCESS_W {
        grfAccessPermissions: rights.unwrap_or(0),
        grfAccessMode: if rights.is_some() {
            GRANT_ACCESS
        } else {
            REVOKE_ACCESS
        },
        grfInheritance: if inherit {
            OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE
        } else {
            0
        },
        Trustee: TRUSTEE_W {
            pMultipleTrustee: null_mut(),
            MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
            TrusteeForm: TRUSTEE_IS_SID,
            TrusteeType: TRUSTEE_IS_UNKNOWN,
            ptstrName: sid.cast(),
        },
    }
}

fn cannot_change(path: &Path, error: u32) -> String {
    format!(
        "Windows doesn't let Patina change who may read {}: {}. Move Patina and the project to folders that you own, on a \
         disk formatted as NTFS, then try again.",
        path.display(),
        std::io::Error::from_raw_os_error(error as i32)
    )
}

fn start(request: &Request, this_run: PSID, program_files: PSID) -> Result<u32, String> {
    // Not the \\?\ form that `real` gives, because .NET would pass it on to code that doesn't expect it.
    real(&request.program)?;
    let program = std::path::absolute(&request.program).map_err(|error| error.to_string())?;
    let mut line = command_line(&program, &request.arguments);
    let mut capabilities = [SID_AND_ATTRIBUTES {
        Sid: program_files,
        Attributes: SE_GROUP_ENABLED as u32,
    }];
    let mut security = SECURITY_CAPABILITIES {
        AppContainerSid: this_run,
        Capabilities: capabilities.as_mut_ptr(),
        CapabilityCount: capabilities.len() as u32,
        Reserved: 0,
    };
    let mut less_privileged: u32 = 1; // PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT
    let mut no_children: u32 = 1; // PROCESS_CREATION_CHILD_PROCESS_RESTRICTED
    let mut job = [job()?];
    // Only these three, so that nothing else this program holds open is passed on.
    let mut streams = [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE]
        // SAFETY: this only asks for a number.
        .map(|it| unsafe { GetStdHandle(it) });
    if streams
        .iter()
        .any(|it| it.is_null() || *it == INVALID_HANDLE_VALUE)
    {
        return Err(
            "It was started without an input or output. Only the geometry worker should start it."
                .into(),
        );
    }
    for stream in streams {
        // SAFETY: a handle of this process.
        unsafe { SetHandleInformation(stream, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) };
    }

    let environment = environment(&request.writable);
    let mut size = 0;
    // No console, because that would be another program.
    // SAFETY: the first call only gives the size. Every value outlives the process creation that reads it.
    unsafe {
        InitializeProcThreadAttributeList(null_mut(), 5, 0, &mut size);
        let mut memory = vec![0usize; size.div_ceil(size_of::<usize>())];
        let list = memory.as_mut_ptr().cast();
        if InitializeProcThreadAttributeList(list, 5, 0, &mut size) == 0 {
            return Err(failed("prepare the sandbox"));
        }
        for (key, value, size) in [
            (
                PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
                (&raw mut security).cast::<c_void>(),
                size_of_val(&security),
            ),
            (
                PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY,
                (&raw mut less_privileged).cast(),
                4,
            ),
            (
                PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY,
                (&raw mut no_children).cast(),
                4,
            ),
            (
                PROC_THREAD_ATTRIBUTE_JOB_LIST,
                job.as_mut_ptr().cast(),
                size_of_val(&job),
            ),
            (
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                streams.as_mut_ptr().cast(),
                size_of_val(&streams),
            ),
        ] {
            if UpdateProcThreadAttribute(list, 0, key as usize, value, size, null_mut(), null())
                == 0
            {
                return Err(failed("prepare the sandbox"));
            }
        }
        let mut startup: STARTUPINFOEXW = std::mem::zeroed();
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = streams[0];
        startup.StartupInfo.hStdOutput = streams[1];
        startup.StartupInfo.hStdError = streams[2];
        startup.lpAttributeList = list;
        let mut process: PROCESS_INFORMATION = std::mem::zeroed();
        let made = CreateProcessW(
            wide(&program).as_ptr(),
            line.as_mut_ptr(),
            null(),
            null(),
            1,
            EXTENDED_STARTUPINFO_PRESENT
                | CREATE_UNICODE_ENVIRONMENT
                | DETACHED_PROCESS
                | CREATE_SUSPENDED,
            environment.as_ptr().cast(),
            null(),
            &startup.StartupInfo,
            &mut process,
        );
        let problem = (made == 0).then(|| failed("start the program in the sandbox"));
        DeleteProcThreadAttributeList(list);
        if let Some(problem) = problem {
            return Err(problem);
        }
        // It hasn't run anything yet.
        if !in_container(process.hProcess, this_run) {
            TerminateProcess(process.hProcess, 1);
            return Err(format!("Windows did not turn the sandbox on. {REPORT}"));
        }
        ResumeThread(process.hThread);
        CloseHandle(process.hThread);
        let mut code = 1;
        if WaitForSingleObject(process.hProcess, INFINITE) != WAIT_OBJECT_0
            || GetExitCodeProcess(process.hProcess, &mut code) == 0
        {
            TerminateProcess(process.hProcess, 1);
        }
        Ok(code)
    }
}

/// Ours, which the worker has already cleared. Windows only makes an AppContainer if LOCALAPPDATA is set. It then points that,
/// TEMP and TMP to folders inside it, which don't exist. A program that wants a temporary file has to make them.
fn environment(writable: &[PathBuf]) -> Vec<u16> {
    let folder = writable
        .first()
        .map(|it| it.as_os_str().to_owned())
        .unwrap_or_default();
    let kept = std::env::vars_os().filter(|(name, _)| !name.eq_ignore_ascii_case("LOCALAPPDATA"));
    let mut block = Vec::new();
    for (name, value) in kept.chain([("LOCALAPPDATA".into(), folder)]) {
        block.extend(
            name.encode_wide()
                .chain(['=' as u16])
                .chain(value.encode_wide())
                .chain([0]),
        );
    }
    block.push(0);
    block
}

/// Stops the program when this one ends, for any reason, and keeps it from starting others, the clipboard and the screen.
/// A crash ends it at once. Otherwise Windows Server waits for its crash reporter, which can't start here.
fn job() -> Result<HANDLE, String> {
    // SAFETY: each structure is plain numbers, and outlives the call that reads it. The job stays open until this
    // program ends.
    unsafe {
        let job = CreateJobObjectW(null(), null());
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
            | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
        limits.BasicLimitInformation.ActiveProcessLimit = 1;
        let screen = JOBOBJECT_BASIC_UI_RESTRICTIONS {
            UIRestrictionsClass: 0xFF,
        }; // All of them.
        if job.is_null()
            || SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            ) == 0
            || SetInformationJobObject(
                job,
                JobObjectBasicUIRestrictions,
                (&raw const screen).cast(),
                size_of_val(&screen) as u32,
            ) == 0
        {
            return Err(failed("limit the program"));
        }
        Ok(job)
    }
}

/// Whether the process is in this AppContainer. Windows doesn't say whether it also left the group of all of them, so a test
/// checks that by trying to read what only that group may.
fn in_container(process: HANDLE, sid: PSID) -> bool {
    let mut token = null_mut();
    // SAFETY: the process was just made by us. Windows fills the buffer with a pointer into the same buffer.
    unsafe {
        if OpenProcessToken(process, TOKEN_QUERY, &mut token) == 0 {
            return false;
        }
        let (mut buffer, mut size) = ([0usize; 16], 0);
        let answered = GetTokenInformation(
            token,
            TokenAppContainerSid,
            buffer.as_mut_ptr().cast(),
            size_of_val(&buffer) as u32,
            &mut size,
        ) != 0;
        CloseHandle(token);
        let found = (*buffer.as_ptr().cast::<TOKEN_APPCONTAINER_INFORMATION>()).TokenAppContainer;
        answered && !found.is_null() && EqualSid(found, sid) != 0
    }
}

fn failed(what: &str) -> String {
    // SAFETY: this only reads a number.
    let error = std::io::Error::from_raw_os_error(unsafe { GetLastError() } as i32);
    format!("Windows couldn't {what}: {error}. {REPORT}")
}

fn real(path: &Path) -> Result<PathBuf, String> {
    path.canonicalize().map_err(|error| {
        format!(
            "{} can't be used: {error}. Check that it exists, then try again.",
            path.display()
        )
    })
}

fn wide(text: impl AsRef<OsStr>) -> Vec<u16> {
    text.as_ref().encode_wide().chain([0]).collect()
}

/// Windows passes one line of text, which most programs split by these rules:
/// https://learn.microsoft.com/cpp/c-language/parsing-c-command-line-arguments
fn command_line(program: &Path, arguments: &[OsString]) -> Vec<u16> {
    let (quote, backslash) = (b'"' as u16, b'\\' as u16);
    let mut line = Vec::new();
    for argument in
        std::iter::once(program.as_os_str()).chain(arguments.iter().map(|it| it.as_os_str()))
    {
        line.push(quote);
        let mut backslashes = 0;
        for unit in argument.encode_wide() {
            if unit == quote {
                // Backslashes count double before a quote, and the quote needs one of its own.
                line.extend(std::iter::repeat_n(backslash, backslashes + 1));
            }
            backslashes = if unit == backslash {
                backslashes + 1
            } else {
                0
            };
            line.push(unit);
        }
        line.extend(std::iter::repeat_n(backslash, backslashes));
        line.extend([quote, b' ' as u16]);
    }
    line.pop();
    line.push(0);
    line
}
