import { useLocation } from "preact-iso";

const ITEMS = [
  { label: "Home", href: "/home", icon: "⌂" },
  { label: "Discover", href: "/discover", icon: "◈" },
  { label: "Search", href: "/search", icon: "⌕" },
  { label: "Library", href: "/library", icon: " “" },
  { label: "My Cinema", href: "/mycinema", icon: "▶" },
  { label: "Downloads", href: "/downloads", icon: "↓" },
  { label: "Calendar", href: "/calendar", icon: " “" },
  { label: "Playlists", href: "/playlists", icon: " “" },
  { label: "Jobs", href: "/jobs", icon: " “" },
  { label: "Profiles", href: "/profiles", icon: " “" },
  { label: "Settings", href: "/settings", icon: "⚙" },
];

export function SideNav() {
  const { url, route } = useLocation();
  return (
    <aside class="sidebar" aria-label="Sidebar">
      {ITEMS.map((it) => {
        const active = url.startsWith(it.href);
        return (
          <a key={it.href} href={it.href} onClick={(e) => { e.preventDefault(); route(it.href); }}
            class={active ? "active" : ""} aria-current={active ? "page" : undefined}>
            <span class="icon" aria-hidden="true">{it.icon}</span>
            <span>{it.label}</span>
          </a>
        );
      })}
    </aside>
  );
}