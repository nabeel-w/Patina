// The download links. They come from GitHub's list of releases when the site is built, so a visitor's browser asks nobody.
import { REPO } from "./paths.ts";

export type Download = {
  system: string;
  label: string;
  file: string;
  url: string;
  megabytes: number;
  signature?: string;
};
export type Release = { version: string; date: string; prerelease: boolean; url: string; downloads: Download[] };

type Asset = { name: string; browser_download_url: string; size: number };
type Listed = { tag_name: string; draft: boolean; prerelease: boolean; published_at: string | null; assets: Asset[] };

/** The names that release.yml gives to the installers. */
const SYSTEMS = [
  { system: "macos", label: "macOS on Apple Silicon", ending: "-macos-arm64.dmg" },
  { system: "windows", label: "Windows x64", ending: "-windows-x64.exe" },
  { system: "linux", label: "Linux x64 (Debian, Ubuntu)", ending: "-linux-x64.deb" },
];

/** The newest full release that has installers. Until there is one, the newest pre-release. */
export function newestRelease(list: unknown): Release | undefined {
  if (!Array.isArray(list)) throw new Error("GitHub's list of releases isn't a list.");
  const found = (list as Listed[])
    .filter((it) => !it.draft && it.published_at && /^v\d+\.\d+\.\d+/.test(it.tag_name))
    .map(read)
    .filter((it) => it.downloads.length > 0)
    .sort((a, b) => b.date.localeCompare(a.date));
  return found.find((it) => !it.prerelease) ?? found[0];
}

function read(listed: Listed): Release {
  const version = listed.tag_name.slice(1);
  const base = `${REPO}/releases/download/${listed.tag_name}/`;
  // Only files of this repository's own release, by the exact name.
  const assets = new Map(
    listed.assets.filter((it) => it.browser_download_url === base + it.name).map((it) => [it.name, it]),
  );
  const downloads = SYSTEMS.flatMap(({ system, label, ending }) => {
    const file = `patina-cad-${version}${ending}`;
    const asset = assets.get(file);
    if (!asset) return [];
    const signature = assets.get(`${file}.minisig`)?.browser_download_url;
    return [
      { system, label, file, url: asset.browser_download_url, megabytes: Math.round(asset.size / 1e6), signature },
    ];
  });
  return {
    version,
    date: listed.published_at as string,
    prerelease: listed.prerelease,
    url: `${REPO}/releases/tag/${listed.tag_name}`,
    downloads,
  };
}
