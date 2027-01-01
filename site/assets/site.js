// A link to a place on the same page loads nothing, so the menu has to be closed.
const menu = document.querySelector("#menu");
menu?.addEventListener("click", (event) => {
  if (event.target.closest("a")) menu.hidePopover?.();
});

// The list of headings closes when somebody picks one, presses Escape or taps beside it. It opens and closes without this too.
const contents = document.querySelector(".contents");
if (contents) {
  document.addEventListener("click", (event) => {
    if (!contents.contains(event.target) || event.target.closest("a")) contents.open = false;
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !contents.open) return;
    contents.open = false;
    contents.querySelector("summary").focus();
  });
}

// Puts the download for the visitor's system first. Without this, all three are shown alike.
const agent = navigator.userAgent;
const system = /Android|iPhone|iPad/.test(agent)
  ? undefined
  : /Windows/.test(agent)
    ? "windows"
    : /Mac OS X/.test(agent)
      ? "macos"
      : /Linux/.test(agent)
        ? "linux"
        : undefined;
const mine = system && document.querySelector(`.button[data-system="${system}"]`);
if (mine) {
  mine.classList.add("main");
  mine.parentElement.prepend(mine);
}
