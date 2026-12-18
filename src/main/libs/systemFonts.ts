import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
const CACHE_TTL_MS = 5 * 60 * 1000;
let cachedFonts: { at: number; fonts: string[] } | null = null;

const WINDOWS_FONT_FAMILIES_SCRIPT = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
  'Add-Type -AssemblyName System.Drawing;',
  '(New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }',
].join(' ');

/** Parse one family name per line, deduplicating and sorting for a stable picker. */
export const parseSystemFontList = (raw: string): string[] => {
  const names = raw
    .split(/\r?\n/)
    .map(line => line.trim().replace(/^['"]|['"]$/g, ''))
    .filter(name => name.length > 0 && name.length <= 120)
    // Symbol/vertical alias families are not useful for interface text.
    .filter(name => !name.startsWith('@'))
    .filter(name => !/^(?:\.?Apple Symbols|Wingdings|Webdings|Symbol|Marlett|Segoe MDL2 Assets|Segoe Fluent Icons)$/i.test(name));
  return Array.from(new Set(names)).sort((a, b) => a.localeCompare(b, 'zh-CN'));
};

const readPlatformFonts = async (): Promise<string[]> => {
  if (process.platform === 'win32') {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_FONT_FAMILIES_SCRIPT],
      { encoding: 'utf8', windowsHide: true, timeout: 8000, maxBuffer: 2 * 1024 * 1024 },
    );
    return parseSystemFontList(stdout);
  }
  if (process.platform === 'linux') {
    const { stdout } = await execFileAsync(
      'fc-list',
      ['--format=%{family}\\n'],
      { encoding: 'utf8', timeout: 8000, maxBuffer: 2 * 1024 * 1024 },
    );
    // fontconfig returns comma-separated localized family aliases.
    return parseSystemFontList(stdout.split('\n').map(line => line.split(',')[0]).join('\n'));
  }
  if (process.platform === 'darwin') {
    const { stdout } = await execFileAsync(
      'system_profiler',
      ['SPFontsDataType', '-json'],
      { encoding: 'utf8', timeout: 15000, maxBuffer: 24 * 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout) as { SPFontsDataType?: Array<Record<string, unknown>> };
    const names: string[] = [];
    for (const entry of parsed.SPFontsDataType ?? []) {
      for (const font of (entry.typefaces as Array<Record<string, unknown>> | undefined) ?? []) {
        const family = font.family;
        if (typeof family === 'string') names.push(family);
      }
      for (const font of (entry.fonts as Array<Record<string, unknown>> | undefined) ?? []) {
        const family = font.family;
        if (typeof family === 'string') names.push(family);
      }
    }
    return parseSystemFontList(names.join('\n'));
  }
  return [];
};

/** Enumerate installed font families for the appearance font picker. */
export const listSystemFonts = async (): Promise<string[]> => {
  if (cachedFonts && Date.now() - cachedFonts.at < CACHE_TTL_MS) {
    return [...cachedFonts.fonts];
  }
  try {
    const fonts = await readPlatformFonts();
    cachedFonts = { at: Date.now(), fonts };
    return [...fonts];
  } catch (error) {
    console.warn('[SystemFonts] failed to enumerate installed fonts:', error);
    return [];
  }
};
