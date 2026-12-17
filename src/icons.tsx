import type { ReactNode } from 'react';

// Shapes from Lucide. License in public/assets/Lucide-LICENSE.txt.
const paths = {
  projects: <><rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/></>,
  document: <><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8l6 6v12a2 2 0 0 1-2 2Z"/><path d="M14 2v6h6M8 13h8m-8 4h8"/></>,
  profile: <><circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/></>,
  logout: <><path d="M10 17l5-5-5-5m5 5H3"/><path d="M13 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6"/></>,
  right: <path d="M5 12h14m-7-7 7 7-7 7"/>,
  left: <path d="m12 19-7-7 7-7m-7 7h14"/>,
  list: <path d="M3 5h.01M3 12h.01M3 19h.01M8 5h13M8 12h13M8 19h13"/>,
  layers: <path d="M12 2 2 7l10 5 10-5-10-5ZM2 12l10 5 10-5M2 17l10 5 10-5"/>,
  activity: <path d="M22 12h-4l-3 9-6-18-3 9H2"/>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></>,
  plus: <path d="M12 5v14M5 12h14"/>,
  eye: <><path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0"/><circle cx="12" cy="12" r="3"/></>,
  "eye-off": <><path d="m2 2 20 20M10.6 10.6a2 2 0 1 0 2.8 2.8"/><path d="M9.9 5.2A10.7 10.7 0 0 1 22 12a11 11 0 0 1-2 3.2M6.5 6.5A11 11 0 0 0 2 12a10.7 10.7 0 0 0 14 6.3"/></>
} satisfies Record<string, ReactNode>;

export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg className="icon" aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}
