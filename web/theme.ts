import { $ } from "./ui.ts";

type Theme = "light" | "dark";
const device = matchMedia("(prefers-color-scheme: dark)");
const root = document.documentElement;
/** Set before the page is drawn by the script in index.html, if the cookie holds a choice. */
const chosen = () => root.dataset.theme as Theme | undefined;
const current = (): Theme => chosen() ?? (device.matches ? "dark" : "light");

const remember = (theme: Theme) => {
  document.cookie = `theme=${theme}; Max-Age=31536000; Path=/; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
};

function show() {
  const next = current() === "dark" ? "Light" : "Dark";
  const words = document.createElement("span");
  words.textContent = ` ${next} mode`;
  $("theme").replaceChildren(`${next === "Light" ? "☀" : "☾"}\uFE0E`, words);
  $("theme").setAttribute("aria-label", `${next} mode`);
  const bar = getComputedStyle(root).getPropertyValue("--plane").trim();
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => { m.content = bar; });
}

export function startTheme() {
  $("theme").addEventListener("click", () => {
    root.dataset.theme = current() === "dark" ? "light" : "dark";
    remember(chosen()!);
    show();
  });
  device.addEventListener("change", show);
  // Safari expires cookies like this after a week, so renew it on every visit.
  const theme = chosen();
  if (theme) remember(theme);
  show();
}
