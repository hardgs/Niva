import { useLocation } from "preact-iso";

const NAV = [
  { id: "home", label: "Home", href: "/home" },
  { id: "discover", label: "Discover", href: "/discover" },
  { id: "search", label: "Search", href: "/search" },
  { id: "library", label: "Library", href: "/library" },
  { id: "mycinema", label: "My Cinema", href: "/mycinema" },
];

export function TopBar() {
  const { url, route } = useLocation();
  return (
    <header class="topbar">
      <a href="/home" class="brand" onClick={(e) => { e.preventDefault(); route("/home"); }}>Niva</a>
      <nav class="hidden md:flex gap-1" aria-label="Primary">
        {NAV.map((n) => {
          const active = url.startsWith(n.href);
          return (
            <a key={n.id} href={n.href}
              onClick={(e) => { e.preventDefault(); route(n.href); }}
              class={`btn btn-ghost btn-small ${active ? "bg-[var(--panel-2)] text-[var(--text)]" : "text-[var(--muted)]"}`}
              aria-current={active ? "page" : undefined}>{n.label}</a>
          );
        })}
      </nav>
      <div class="flex-1" />
      <input class="nav-search" type="search" placeholder="Search titles, people, genres…"
        aria-label="Search"
        onKeyDown={(e) => {
          if (e.key === "Enter") route("/search?q=" + encodeURIComponent((e.target as HTMLInputElement).value));
        }} />
      <a href="/settings" class="icon-btn" onClick={(e) => { e.preventDefault(); route("/settings"); }} aria-label="Settings">⚙</a>
    </header>
  );
}