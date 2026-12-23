import { signal, computed } from "@preact/signals";

export const token = signal<string>(localStorage.getItem("niva.at") || "");
export const refreshToken = signal<string>(localStorage.getItem("niva.rt") || "");
export const server = signal<string>(localStorage.getItem("niva_server") || "");
export const user = signal<any>(null);
export const profiles = signal<any[]>([]);
export const activeProfile = signal<string>(localStorage.getItem("niva.profile") || "");
export const theme = signal<string>(localStorage.getItem("niva.theme") || "midnight");
export const toastMsg = signal<string | null>(null);

export function showToast(msg: string) {
  toastMsg.value = msg;
  setTimeout(() => { if (toastMsg.value === msg) toastMsg.value = null; }, 3200);
}

export const isAuthed = computed(() => !!user.value && !!token.value);

export function setToken(t: string) {
  token.value = t;
  try { localStorage.setItem("niva.at", t); } catch {}
}
export function setRefresh(t: string) {
  refreshToken.value = t;
  try { localStorage.setItem("niva.rt", t); } catch {}
}
export function signOutLocal() {
  token.value = "";
  refreshToken.value = "";
  user.value = null;
  profiles.value = [];
  try { localStorage.removeItem("niva.at"); localStorage.removeItem("niva.rt"); } catch {}
}