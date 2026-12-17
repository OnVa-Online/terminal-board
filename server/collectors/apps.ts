import type { AppKind } from "../types.ts";

/**
 * Step 4: what a front app or a Drive file is, for the page and for the time estimate.
 */

/** Bundle id prefixes, checked in order. */
const BUNDLES: [string, AppKind][] = [
  ["com.mitchellh.ghostty", "terminal"],
  ["com.apple.Terminal", "terminal"],
  ["com.googlecode.iterm2", "terminal"],
  ["dev.warp.", "terminal"],
  ["com.figma.", "design"],
  ["com.adobe.illustrator", "design"],
  ["com.adobe.Photoshop", "design"],
  ["com.adobe.InDesign", "design"],
  ["com.adobe.", "design"],
  ["com.seriflabs.", "design"],
  ["com.canva.", "design"],
  ["com.bohemiancoding.sketch", "design"],
  ["com.pixelmatorteam.", "design"],
  ["org.blenderfoundation.", "3d"],
  ["org.mozilla.", "browser"],
  ["com.google.Chrome", "browser"],
  ["com.apple.Safari", "browser"],
  ["company.thebrowser.", "browser"],
  ["com.brave.", "browser"],
  ["com.microsoft.edgemac", "browser"],
  ["com.microsoft.VSCode", "code"],
  ["com.todesktop.230313mzl4w4u92", "code"], // Cursor
  ["dev.zed.", "code"],
  ["com.apple.dt.Xcode", "code"],
  ["md.obsidian", "office"],
  ["com.apple.iWork.", "office"],
  ["com.microsoft.", "office"],
  ["com.apple.Preview", "office"],
  ["com.apple.finder", "other"],
];

/** Names, when the bundle id is unknown (e.g. Affinity 3 "Affinity", Blender "Blender"). */
const NAMES: [RegExp, AppKind][] = [
  [/affinity|illustrator|photoshop|indesign|figma|sketch|pixelmator|recraft/i, "design"],
  [/blender|cinema 4d|houdini/i, "3d"],
  [/ghostty|terminal|iterm|warp/i, "terminal"],
  [/firefox|chrome|safari|arc|brave|edge/i, "browser"],
];

export function appKind(bundle: string | null, name: string | null): AppKind {
  if (bundle) for (const [prefix, kind] of BUNDLES) if (bundle.startsWith(prefix)) return kind;
  if (name) for (const [re, kind] of NAMES) if (re.test(name)) return kind;
  return "other";
}

/** The screen is locked or the screen saver runs: the user is away. */
export const isLockApp = (bundle: string | null, name: string | null) =>
  bundle === "com.apple.loginwindow" || bundle === "com.apple.ScreenSaver.Engine" || name === "loginwindow" || name === "ScreenSaverEngine";

/** File extensions worth showing (work done in graphic apps or documents). Code and notes are terminal work: not listed. */
const EXTENSIONS: Record<string, [string, AppKind]> = {
  af: ["Affinity", "design"],
  afdesign: ["Affinity", "design"],
  afphoto: ["Affinity", "design"],
  afpub: ["Affinity", "design"],
  ai: ["Illustrator", "design"],
  psd: ["Photoshop", "design"],
  psb: ["Photoshop", "design"],
  indd: ["InDesign", "design"],
  fig: ["Figma", "design"],
  sketch: ["Sketch", "design"],
  svg: ["SVG", "design"],
  eps: ["EPS", "design"],
  blend: ["Blender", "3d"],
  glb: ["3D", "3d"],
  gltf: ["3D", "3d"],
  fbx: ["3D", "3d"],
  obj: ["3D", "3d"],
  png: ["Image", "image"],
  jpg: ["Image", "image"],
  jpeg: ["Image", "image"],
  webp: ["Image", "image"],
  gif: ["Image", "image"],
  tif: ["Image", "image"],
  tiff: ["Image", "image"],
  heic: ["Image", "image"],
  mp4: ["Vidéo", "video"],
  mov: ["Vidéo", "video"],
  webm: ["Vidéo", "video"],
  pdf: ["PDF", "office"],
  doc: ["Word", "office"],
  docx: ["Word", "office"],
  xls: ["Excel", "office"],
  xlsx: ["Excel", "office"],
  ppt: ["PowerPoint", "office"],
  pptx: ["PowerPoint", "office"],
  pages: ["Pages", "office"],
  numbers: ["Numbers", "office"],
  key: ["Keynote", "office"],
  odt: ["Writer", "office"],
  ods: ["Calc", "office"],
};

export function fileApp(name: string): { app: string; kind: AppKind } | null {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  const hit = EXTENSIONS[name.slice(dot + 1).toLowerCase()];
  return hit ? { app: hit[0], kind: hit[1] } : null;
}

/**
 * Lock file -> name of the open document:
 * "x.af~lock~" (Affinity), "~$x.docx" (Office), ".~lock.x.docx#" (LibreOffice).
 */
export function lockTarget(name: string): string | null {
  if (name.endsWith("~lock~") && name.length > 6) return name.slice(0, -6);
  if (name.startsWith("~$") && name.length > 2) return name.slice(2);
  if (name.startsWith(".~lock.") && name.endsWith("#")) return name.slice(7, -1);
  return null;
}

/** Does a front app name match the app of a file ("Affinity" ~ "Affinity Designer 2", "Adobe Illustrator 2026" ~ "Illustrator")? */
export function sameApp(frontName: string | null, fileAppName: string): boolean {
  if (!frontName) return false;
  return frontName.toLowerCase().includes(fileAppName.toLowerCase());
}

/** Case, accents, spaces and punctuation stripped: "Mairie de Val-Fleuri" -> "mairiedevalfleuri". */
export const squash = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
