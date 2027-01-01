import { useLocation } from "preact-iso";
import { Icon } from "./Icon";

const ITEMS = [
  { label: "Board", href: "/home", icon: "home" },
  { label: "Discover", href: "/discover", icon: "compass" },
  { label: "Library", href: "/library", icon: "library" },
  { label: "Search", href: "/search", icon: "search" },
  { label: "Settings", href: "/settings", icon: "settings" },
];

export function BottomNav() {
  const { url, route } = useLocation();
  const isActive = (href: string) => (href === "/home" ? url === "/" || url.startsWith("/home") : url.startsWith(href));
  return (
    <nav class="bottomnav" aria-label="Bottom navigation">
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
            <Icon name={it.icon} size={20} />
            {it.label}
          </a>
        );
      })}
    </nav>
  );
}
