import { useLocation } from "preact-iso";

const ITEMS = [
  { label: "Home", href: "/home", icon: "⌂" },
  { label: "Discover", href: "/discover", icon: "◈" },
  { label: "Search", href: "/search", icon: "⌕" },
  { label: "Library", href: "/library", icon: " “" },
  { label: "More", href: "/settings", icon: "⚙" },
];

export function BottomNav() {
  const { url, route } = useLocation();
  return (
    <nav class="bottomnav" aria-label="Bottom">
      {ITEMS.map((it) => {
        const active = url.startsWith(it.href);
        return (
          <a key={it.href} href={it.href} onClick={(e) => { e.preventDefault(); route(it.href); }}
            class={active ? "active" : ""} aria-current={active ? "page" : undefined}>
            <span class="icon" aria-hidden="true">{it.icon}</span>
            {it.label}
          </a>
        );
      })}
    </nav>
  );
}