# Installing Patina

> [!NOTE]
> **The first release, 0.1.0-beta.1, is a pre-release.** Get it from the [releases page](https://github.com/nabeel-w/Patina/releases), where each version has its files under "Assets". Tests install and use every installer on all three systems. As far as we know, few people have, so please [tell us](https://github.com/nabeel-w/Patina/issues) what goes wrong. You can also [run Patina from source](../README.md#try-it).

The files are called `patina-cad`, because other projects already use the name Patina. The app is called Patina, and the command is `patina`.

| System | File | Needs |
| --- | --- | --- |
| macOS on Apple Silicon | `patina-cad-<version>-macos-arm64.dmg` | macOS 15 or later |
| Windows x64 | `patina-cad-<version>-windows-x64.exe` | Windows 10 or later. If WebView2 is missing, the installer downloads it from Microsoft |
| Linux x64 | `patina-cad-<version>-linux-x64.deb` | Debian 12, Ubuntu 22.04 or later. `apt` adds what is missing, such as [Bubblewrap](#linux) |

.NET, PicoGK and everything else are inside. Patina needs no account and sends nothing about you to anyone. If you connect an AI model from a cloud provider, it gets what you write and what its tools show it.

## Check the download first

Every file is signed with [minisign](https://jedisct1.github.io/minisign/). The signature shows that a file comes from Patina's maintainer and hasn't changed. Get the file, the `.minisig` beside it, and `minisign.pub` from the top of this repository. Then:

```sh
minisign -V -p minisign.pub -m patina-cad-<version>-macos-arm64.dmg
```

It must say that the signature is verified, and name the version and the file. Install minisign with `brew install minisign`, `apt install minisign`, or on Windows `winget install jedisct1.minisign`.

## Your computer will warn you

Patina isn't signed with a paid Apple or Microsoft certificate yet ([#211](https://github.com/nabeel-w/Patina/issues/211)), so both systems warn that they don't know who made it. That is why checking the signature matters.

**macOS**

1. Open the `.dmg` and drag Patina to Applications.
2. Open Patina. macOS says that it can't check it. Choose **Done**, not **Move to Bin**.
3. Open **System Settings → Privacy & Security**, scroll down, and choose **Open Anyway** beside Patina.

**Windows**

1. Run the `.exe`. If SmartScreen says "Windows protected your PC", choose **More info**, then **Run anyway**.
2. It installs only for you, and needs no administrator.

**Linux**

```sh
sudo apt install ./patina-cad-<version>-linux-x64.deb
```

### Linux

Patina runs every model in a sandbox, which on Linux it makes with [Bubblewrap](https://github.com/containers/bubblewrap). The package brings it along. If you run Patina from source, install it yourself, for example with `sudo apt install bubblewrap`.

**Ubuntu 24.04** stops most programs from making a sandbox. Ubuntu 26.04 does too, but it already has a rule for Bubblewrap, so there you can skip this. We haven't tried the versions between them. The package adds a rule that lets one program make them, Patina's own sandbox launcher, and takes the rule away when you remove Patina. If you run Patina from source, an administrator has to allow it once, after `bun run build`:

```sh
sudo sh sandbox/allow-on-ubuntu.sh
```

The rule names the launcher's place, so run it again if you move the folder. Any program that you run could replace that file and use the permission, because the folder is yours. That gives it only what every program can do on most other Linux systems. The script says where the rule is and how to undo it.

**If Patina still refuses to build:** the sandbox can't start in most containers, or where an administrator has switched off "user namespaces". Patina never builds without it.

## Using the command

The command comes with the app, for building, checking, saving and connecting agents. Requirements are [approved in the app](agent.md#approving-requirements).

| System | The command |
| --- | --- |
| Linux | `patina` |
| macOS | `/Applications/Patina.app/Contents/MacOS/patina`. To type only `patina`, run `sudo ln -s /Applications/Patina.app/Contents/MacOS/patina /usr/local/bin/patina` |
| Windows | `& "$env:LOCALAPPDATA\Patina\patina.exe"` in PowerShell |

## Updating and removing

The first time it starts, Patina asks whether it may look for a new version each time. If you agree, it asks GitHub, which sees your internet address. You can change this under **Settings → Updates**, or look by hand there.

- **You decide.** Patina shows the new version and installs it only when you press **Install and restart**.
- **Changed checks come first.** If a check now gives different results from the version you have, Patina says which and how, including in versions you skipped. Saved versions keep the results they were saved with.
- **Every update is checked.** Its signature must be from Patina's maintainer and name that version, or nothing is installed.
- **On Linux,** Patina downloads and checks the package, then shows the `apt` command, because installing it needs your password.
- **On Windows,** close other programs that use Patina first, such as Claude Code connected to it. Windows can't replace a program that is running, and Patina says so.
- **Pre-releases** such as `0.1.0-beta.1` aren't offered. Install those by hand, over the old version.
- **On macOS, a new version may have to ask for your keys.** macOS treats it as another program, and asks whether it may use the keys and the ChatGPT sign-in that the old one kept. Enter your Mac password and choose **Always Allow**. If macOS won't accept that, which happened to us once, open the Keychain Access app, search for `dev.patina`, delete those entries, and add the keys or sign in again.

To remove Patina:


- **macOS:** move Patina from Applications to the Bin.
- **Windows:** use **Settings → Apps → Installed apps**.
- **Linux:** `sudo apt remove patina-cad`.

Your projects are ordinary folders, and are never removed. Keys that you added with `patina keys set` stay in the system's keychain: remove them first with `patina keys remove`.
