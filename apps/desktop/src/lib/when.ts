// Times as people say them. The core sends them in UTC, and the window shows them in the computer's own time.

/** "just now", "5 min ago", then the time of day, then the date. Undefined for a time that can't be read. */
export function when(iso: string, now = new Date()): string | undefined {
  const at = new Date(iso);
  const seconds = (now.getTime() - at.getTime()) / 1000;
  if (!Number.isFinite(seconds)) return undefined;
  if (seconds >= -60 && seconds < 60) return "just now";
  if (seconds >= 60 && seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (at.toDateString() === now.toDateString()) return `today, ${time}`;
  const date = at.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
  return `${date}, ${time}`;
}

/** The whole date and time, for a tooltip. */
export const exactly = (iso: string) => {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : at.toLocaleString("en-GB", { dateStyle: "long", timeStyle: "medium" });
};
