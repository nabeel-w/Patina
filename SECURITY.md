# Security

Patina runs code that an AI model wrote, keeps keys and sign-ins, and opens projects that can come from other people. If you find a way around what protects you there, please tell us privately first.

## Reporting a problem

**[Report it privately on GitHub](https://github.com/nabeel-w/Patina/security/advisories/new)**, or open this repository's **Security** tab and choose **Report a vulnerability**. You need a GitHub account. Only the maintainer and you can read it.

Please don't open a public issue for it, and don't put a real key, sign-in or private project in the report. It helps to say:

- what someone could do with it, and what they need first, such as getting you to open their project
- the steps, with a small project or model if you have one
- your system, and what `patina --version` prints

Patina is a small project, so we can't promise how fast we answer. We will say whether we can repeat it, tell you when it is fixed, and name you in the changelog if you like. There is no reward.

A check that gives a wrong result isn't a security problem, although it matters just as much. Open an [issue](https://github.com/nabeel-w/Patina/issues/new/choose) for that.

## Which versions get fixes

Only the newest release, and `main`. Nothing has been released yet. The desktop app can [look for updates](docs/installing.md#updating-and-removing), and each file is [signed](docs/installing.md#check-the-download-first).

## What counts

| Please report | Known already |
| --- | --- |
| A model that reads your files, uses the network, starts a program or writes outside its build folder | It can fill the disk until its time runs out, and see some facts about the computer. [Each sandbox's section](docs/architecture.md#running-generated-code-safely) lists what it doesn't cover |
| Opening, building or checking somebody else's project runs its code outside the sandbox, or reads or changes files elsewhere | An agent with its own shell runs outside Patina's sandbox, with your rights |
| A key or sign-in that ends up in a file, a log, a project, a model or a page | Any program that you run as yourself may be able to ask your system's keychain for it |
| An agent tool, `patina serve` or a page that approves a requirement or changes a result | A program running as you can edit a project's files, and so fake an approval ([#205](https://github.com/nabeel-w/Patina/issues/205)) |
| An update that installs without your agreement or without the right signature | macOS and Windows warn about the installers, because they have no paid certificate ([#211](https://github.com/nabeel-w/Patina/issues/211)) |

[Security](docs/security.md) explains these limits, and what was reviewed before the first release.
