import { useState } from "preact/hooks";
import { useLocation } from "preact-iso";
import { Icon } from "./Icon";

export function TopBar() {
  const { route } = useLocation();
  const [q, setQ] = useState("");
  return (
    <header class="topbar">
      <a href="/home" class="brand" onClick={(e) => { e.preventDefault(); route("/home"); }}>
        <span class="logo-mark" aria-hidden="true"><Icon name="play" size={16} /></span>
        <span>Niva</span>
      </a>
      <form
        class="nav-search-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) route("/search?q=" + encodeURIComponent(q.trim()));
        }}
      >
        <Icon name="search" size={18} />
        <input
          class="nav-search"
          type="search"
          value={q}
          onInput={(e) => setQ((e.target as HTMLInputElement).value)}
          placeholder="Search titles, people, genres…"
          aria-label="Search"
        />
      </form>
      <div class="topbar-actions">
        <a href="/profiles" class="icon-btn" onClick={(e) => { e.preventDefault(); route("/profiles"); }} aria-label="Profiles">
          <Icon name="user" size={18} />
        </a>
        <a href="/settings" class="icon-btn" onClick={(e) => { e.preventDefault(); route("/settings"); }} aria-label="Settings">
          <Icon name="settings" size={18} />
        </a>
      </div>
    </header>
  );
}
