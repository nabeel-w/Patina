// Runs commands with the tools installed in .tools, so nothing outside this folder is used or changed.
import { delimiter, join } from "node:path";

export const root = join(import.meta.dir, "..");
export const tools = join(root, ".tools");
export const windows = process.platform === "win32";

export const env: Record<string, string | undefined> = {
  ...process.env,
  DOTNET_ROOT: join(tools, "dotnet"),
  DOTNET_CLI_HOME: join(tools, "home"),
  NUGET_PACKAGES: join(tools, "nuget"),
  DOTNET_NOLOGO: "1",
  DOTNET_CLI_TELEMETRY_OPTOUT: "1",
  // Without this, the first run adds a certificate to the user's keychain.
  DOTNET_GENERATE_ASPNET_CERTIFICATE: "false",
  RUSTUP_HOME: join(tools, "rustup"),
  CARGO_HOME: join(tools, "cargo"),
};
// Windows may call this variable "Path".
const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
env[pathKey] = [join(tools, "dotnet"), join(tools, "cargo", "bin"), env[pathKey]].join(delimiter);

export async function run(command: string[], cwd = root): Promise<void> {
  console.log(`\n› ${command.join(" ")}`);
  const program = Bun.which(command[0] ?? "", { PATH: env[pathKey] });
  if (!program) throw new Error(`${command[0]} is not installed. Run "bun run setup" first.`);
  const code = await Bun.spawn([program, ...command.slice(1)], { cwd, env, stdio: ["inherit", "inherit", "inherit"] })
    .exited;
  if (code !== 0) throw new Error(`"${command.join(" ")}" failed with exit code ${code}.`);
}

// Runs one tool by hand, for example: bun scripts/tools.ts dotnet --version
if (import.meta.main) await run(process.argv.slice(2));
