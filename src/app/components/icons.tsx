/** Icone SVG minimali (nessuna dipendenza esterna). */
type P = { size?: number };
const svg = (path: React.ReactNode, size = 16) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {path}
  </svg>
);

export const IconNew = ({ size }: P) => svg(<><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6" /></>, size);
export const IconImport = ({ size }: P) => svg(<><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></>, size);
export const IconHome = ({ size }: P) => svg(<><path d="m3 11 9-7 9 7" /><path d="M5 10v10h14V10" /></>, size);
export const IconFrame = ({ size }: P) => svg(<><path d="M4 9V4h5" /><path d="M20 9V4h-5" /><path d="M4 15v5h5" /><path d="M20 15v5h-5" /><circle cx="12" cy="12" r="2.5" /></>, size);
export const IconSolid = ({ size }: P) => svg(<><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z" fill="currentColor" fillOpacity={0.35} /><path d="m4 7.5 8 4.5 8-4.5M12 12v9" /></>, size);
export const IconWire = ({ size }: P) => svg(<><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z" /><path d="m4 7.5 8 4.5 8-4.5M12 12v9M4 16.5l8-4.5 8 4.5M12 3v9" /></>, size);
export const IconSolidWire = ({ size }: P) => svg(<><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z" fill="currentColor" fillOpacity={0.35} /><path d="m4 7.5 8 4.5 8-4.5M12 12v9M4 16.5l8-4.5 8 4.5M12 3v9" /></>, size);
export const IconSelect = ({ size }: P) => svg(<><path d="m5 3 13 7-6 1.5L9.5 18z" /></>, size);
export const IconEye = ({ size }: P) => svg(<><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>, size);
export const IconEyeOff = ({ size }: P) => svg(<><path d="M3 3l18 18" /><path d="M10.6 5.1A10.6 10.6 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.2M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7c1.7 0 3.2-.4 4.5-1.1" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></>, size);
export const IconTrash = ({ size }: P) => svg(<><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></>, size);
export const IconPanelLeft = ({ size }: P) => svg(<><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" /></>, size);
export const IconPanelRight = ({ size }: P) => svg(<><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M15 4v16" /></>, size);
export const IconClose = ({ size }: P) => svg(<><path d="M6 6l12 12M18 6 6 18" /></>, size);
export const IconMove = ({ size }: P) => svg(<><path d="M12 3v18M3 12h18" /><path d="m9 6 3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3" /></>, size);
export const IconUndo = ({ size }: P) => svg(<><path d="M9 14 4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" /></>, size);
export const IconRedo = ({ size }: P) => svg(<><path d="m15 14 5-5-5-5" /><path d="M20 9H10a6 6 0 0 0 0 12h3" /></>, size);
export const IconRepair = ({ size }: P) => svg(<><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z" /></>, size);
export const IconPlaneCut = ({ size }: P) => svg(<><path d="m3 15 9-5 9 5" /><path d="M12 3v7M7 6l5-3 5 3" /><path d="M5 18h14" strokeDasharray="2 2" /></>, size);
export const IconSurfaceCut = ({ size }: P) => svg(<><circle cx="12" cy="8" r="4" /><path d="M5 21c0-4 3-7 7-7s7 3 7 7" /><path d="M8.5 14.5c1 1 2.2 1.5 3.5 1.5s2.5-.5 3.5-1.5" strokeDasharray="2 2" /></>, size);
export const IconPin = ({ size }: P) => svg(<><rect x="9" y="3" width="6" height="12" rx="1.5" /><path d="M7 15h10M12 15v6" /></>, size);
export const IconExport = ({ size }: P) => svg(<><path d="M12 15V3" /><path d="m7 8 5-5 5 5" /><path d="M5 21h14" /></>, size);
export const IconFolder = ({ size }: P) => svg(<><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></>, size);
export const IconInfo = ({ size }: P) => svg(<><circle cx="12" cy="12" r="9" /><path d="M12 11v6" /><path d="M12 7.5v.5" /></>, size);
export const IconHelp = ({ size }: P) => svg(<><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.7" /><path d="M12 17v.5" /></>, size);
export const IconPaint = ({ size }: P) => svg(<><path d="M19 11 11 3 3.5 10.5a2 2 0 0 0 0 2.8l5.2 5.2a2 2 0 0 0 2.8 0z" /><path d="m5 12 14-1" /><path d="M20 14s2 2.4 2 3.6a2 2 0 0 1-4 0c0-1.2 2-3.6 2-3.6z" /></>, size);
