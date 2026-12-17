const pad = (n: number) => String(n).padStart(2, "0");
const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

export const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** "11:29", "hier 23:11" or "03/11 13:23". */
export function when(iso: string | null, now = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (sameDay(d, now)) return hhmm(d);
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return `hier ${hhmm(d)}`;
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${hhmm(d)}`;
}

export const hoursSince = (iso: string | null, now = new Date()) =>
  iso ? (now.getTime() - new Date(iso).getTime()) / 3_600_000 : 0;

/** "22 h", "2 j". */
export function ago(hours: number): string {
  return hours >= 48 ? `${Math.floor(hours / 24)} j` : `${Math.floor(hours)} h`;
}

/** "/Users/me/Sites/x" -> "~/Sites/x". */
export function tilde(path: string, home: string | null): string {
  if (home && (path === home || path.startsWith(home + "/"))) return "~" + path.slice(home.length);
  return path;
}

export const shortTty = (tty: string) => tty.replace(/^\/dev\//, "");

export function clock(d: Date): string {
  const day = d.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
  return `${day} · ${hhmm(d)}`;
}

/** 200 -> "3 h 20", 40 -> "40 min", 0 -> "0 min". */
export function minutes(n: number): string {
  if (n < 60) return `${n} min`;
  const h = Math.floor(n / 60);
  const m = n % 60;
  return m ? `${h} h ${pad(m)}` : `${h} h`;
}

/** "à l'instant", "il y a 20 min", "il y a 3 h", then the day and time. */
export function since(iso: string, now = new Date()): string {
  const min = Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  if (min < 6 * 60) return `il y a ${Math.floor(min / 60)} h`;
  return when(iso, now);
}

/** 950 -> "950", 412300 -> "412 k", 8_880_000 -> "8,9 M", 632_000_000 -> "632 M". */
export function tokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return `${Math.round(n / 1000)} k`;
  const m = n / 1e6;
  return `${m < 100 ? m.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) : Math.round(m)} M`;
}

/** US dollars: "< 0,01 $", "4,37 $", "276 $". */
export function usd(n: number): string {
  if (n > 0 && n < 0.01) return "< 0,01 $";
  return `${n.toLocaleString("fr-FR", { minimumFractionDigits: n < 100 ? 2 : 0, maximumFractionDigits: n < 100 ? 2 : 0 })} $`;
}
