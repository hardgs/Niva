import { useLocation } from "preact-iso";
import { Icon } from "./Icon";

const ITEMS = [
  { label: "Board", href: "/home", icon: "home" },
  { label: "Discover", href: "/discover", icon: "compass" },
  { label: "Library", href: "/library", icon: "library" },
  { label: "Calendar", href: "/calendar", icon: "calendar" },
  { label: "Cinema", href: "/mycinema", icon: "play" },
  { label: "Downloads", href: "/downloads", icon: "download" },
  { label: "Settings", href: "/settings", icon: "settings" },
];

export function SideNav() {
  const { url, route } = useLocation();
  const isActive = (href: string) => (href === "/home" ? url === "/" || url.startsWith("/home") : url.startsWith(href));
  return (
    <aside class="sidebar" aria-label="Main navigation">
      <a href="/home" class="nav-logo" onClick={(e) => { e.preventDefault(); route("/home"); }} aria-label="Niva home">
        <span class="logo-mark" aria-hidden="true"><Icon name="play" size={18} /></span>
        <span class="logo-text">Niva</span>
      </a>
      <nav class="side-nav">
        {ITEMS.map((it) => {
          const active = isActive(it.href);
          return (
            <a
              key={it.href}
              href={it.href}
              onClick={(e) => { e.preventDefault(); route(it.href); }}
              class={active ? "active" : ""}
              aria-current={active ? "page" : undefined}
            >
              <Icon name={it.icon} size={22} />
              <span>{it.label}</span>
            </a>
          );
        })}
      </nav>
    </aside>
  );
}
