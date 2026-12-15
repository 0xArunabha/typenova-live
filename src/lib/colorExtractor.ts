import type { Theme } from '@/data/constants';
import { makeTheme, rgbMap } from '@/data/constants';

// Basic HSL interface
interface HSL { h: number; s: number; l: number; }
interface RGB { r: number; g: number; b: number; }

function rgbToHsl(r: number, g: number, b: number): HSL {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0, l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      case b: h = (r - g) / d + 4; break;
    }
    h /= 6;
  }
  return { h, s, l };
}

export function hslToRgb(h: number, s: number, l: number): RGB {
  let r: number, g: number, b: number;
  if (s === 0) {
    r = g = b = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hueToRgb = (t: number) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    r = hueToRgb(h + 1 / 3);
    g = hueToRgb(h);
    b = hueToRgb(h - 1 / 3);
  }
  return {
    r: Math.round(r * 255),
    g: Math.round(g * 255),
    b: Math.round(b * 255),
  };
}

/**
 * Calibrates an extracted HSL color so that it guarantees high WCAG contrast,
 * vibrant cybernetic saturation, and crystal-clear readability when used for text,
 * glows, and active controls on dark/black glass UI.
 *
 * Blue/indigo hues have low relative luminance (only ~0.0722), so dark/navy blue
 * pixels from wallpapers look muddy and unreadable on dark backgrounds.
 * We boost blue lightness to 0.66–0.72 (radiant electric azure/sky blue).
 */
export function calibrateGlowRgb(hsl: HSL): RGB {
  const hDeg = hsl.h * 360;
  // Ensure vibrant saturation (0.80 - 0.95) for neon cyberpunk glow
  const s = Math.min(1, Math.max(hsl.s, 0.85));

  let targetL = hsl.l;
  if (hDeg >= 200 && hDeg <= 265) {
    // Blue / indigo / deep sky: must be at least 0.66 lightness to be vibrant and readable on dark UI
    targetL = Math.max(targetL, 0.66);
  } else if (hDeg > 265 && hDeg <= 300) {
    // Purple / violet: must be at least 0.62 lightness
    targetL = Math.max(targetL, 0.62);
  } else if (hDeg >= 340 || hDeg <= 15) {
    // Red / rose: must be at least 0.60 lightness
    targetL = Math.max(targetL, 0.60);
  } else {
    // Cyan, green, amber, orange: naturally high luminance, clamp to at least 0.52
    targetL = Math.max(targetL, 0.52);
  }

  // Prevent washed-out whites
  targetL = Math.min(targetL, 0.78);

  return hslToRgb(hsl.h, s, targetL);
}

// Map a hue to the closest tailwind color family in our rgbMap
export function getClosestAccent(hsl: HSL): string {
  const h = hsl.h * 360;
  if (hsl.s < 0.15 || hsl.l < 0.15 || hsl.l > 0.85) return 'zinc'; // Grayscale
  
  if (h >= 345 || h < 15) return 'rose';
  if (h >= 15 && h < 45) return 'orange';
  if (h >= 45 && h < 65) return 'amber';
  if (h >= 65 && h < 150) return 'emerald'; // broad green
  if (h >= 150 && h < 175) return 'teal';
  if (h >= 175 && h < 205) return 'cyan';
  if (h >= 205 && h < 240) return 'sky';
  if (h >= 240 && h < 265) return 'sky'; // Bright sky blue instead of muddy dark blue
  if (h >= 265 && h < 295) return 'purple';
  if (h >= 295 && h < 345) return 'fuchsia';
  
  return 'cyan';
}

export const ACCENT_SWATCHES = [
  { id: 'auto', label: 'Auto Detect', color: 'rgb(34,211,238)', border: '#22d3ee' },
  { id: 'cyan', label: 'Cyan Glow', color: 'rgb(6,182,212)', border: '#06b6d4' },
  { id: 'fuchsia', label: 'Neon Pink', color: 'rgb(217,70,239)', border: '#d946ef' },
  { id: 'emerald', label: 'Matrix Lime', color: 'rgb(16,185,129)', border: '#10b981' },
  { id: 'amber', label: 'Sunset Gold', color: 'rgb(245,158,11)', border: '#f59e0b' },
  { id: 'purple', label: 'Deep Violet', color: 'rgb(168,85,247)', border: '#a855f7' },
  { id: 'rose', label: 'Crimson Rose', color: 'rgb(244,63,94)', border: '#f43f5e' },
  { id: 'sky', label: 'Nordic Ice', color: 'rgb(14,165,233)', border: '#0ea5e9' },
] as const;

export function extractThemeFromImage(dataUrl: string, customAccentOverride?: string): Promise<Theme> {
  return new Promise((resolve) => {
    const fallbackAccent = (customAccentOverride && customAccentOverride !== 'auto') ? customAccentOverride : 'cyan';
    const fallbackTheme = makeTheme(
      'wallpaper',
      'bg-black/60',
      `text-${fallbackAccent}-300`,
      fallbackAccent,
      undefined,
      '6,182,212'
    );

    const img = new Image();
    img.crossOrigin = 'Anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(fallbackTheme);

        // Scale down for faster processing
        const MAX_SIZE = 200;
        let width = img.width || img.naturalWidth || 100;
        let height = img.height || img.naturalHeight || 100;
        if (width <= 0 || height <= 0) return resolve(fallbackTheme);

        if (width > height) {
          if (width > MAX_SIZE) {
            height = height * (MAX_SIZE / width);
            width = MAX_SIZE;
          }
        } else {
          if (height > MAX_SIZE) {
            width = width * (MAX_SIZE / height);
            height = MAX_SIZE;
          }
        }

        canvas.width = Math.max(1, Math.floor(width));
        canvas.height = Math.max(1, Math.floor(height));
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        let data: Uint8ClampedArray;
        try {
          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          data = imageData.data;
        } catch (canvasErr) {
          console.warn('[colorExtractor] Canvas tainted by cross-origin policy or read failed:', canvasErr);
          return resolve(fallbackTheme);
        }

        let bestScore = -1;
        let bestHsl: HSL = { h: 0.5, s: 0.8, l: 0.5 };

        // Sample pixels with vibrant color filtration (skip muddy grays and washed out whites)
        for (let i = 0; i < data.length; i += 16) {
          const r = data[i];
          const g = data[i+1];
          const b = data[i+2];
          const a = data[i+3];
          if (a < 128) continue;

          const hsl = rgbToHsl(r, g, b);
          
          // Skip unsaturated colors (grays, whites, washed out haze) and extreme darks/lights
          if (hsl.s < 0.25 || hsl.l < 0.15 || hsl.l > 0.85) continue;

          // Reward rich saturation with balanced lightness
          const lightnessSweetspot = 1 - Math.abs(0.55 - hsl.l) * 2;
          const score = (hsl.s * 3.5) + (lightnessSweetspot * 1.5);

          if (score > bestScore) {
            bestScore = score;
            bestHsl = hsl;
          }
        }

        // If no vibrant pixel met the threshold, fallback to default neon cyan
        if (bestScore <= 0) {
          bestHsl = { h: 0.52, s: 0.9, l: 0.5 };
        }

        const autoAccent = getClosestAccent(bestHsl);
        const hasCustomAccent = customAccentOverride && customAccentOverride !== 'auto';
        const accent = hasCustomAccent ? customAccentOverride : autoAccent;

        // If user explicitly chose a preset accent swatch (e.g. sky, amber, cyan), use that preset's calibrated rgbMap value.
        // In auto mode, calibrate the extracted pixel with calibrateGlowRgb to guarantee high-contrast, luminous readability on dark UI.
        const calibratedRgb = hasCustomAccent && rgbMap[accent]
          ? null
          : calibrateGlowRgb(bestHsl);

        const glowPrimary = calibratedRgb
          ? `${calibratedRgb.r},${calibratedRgb.g},${calibratedRgb.b}`
          : (rgbMap[accent] || '34,211,238');
        
        const customTheme = makeTheme(
          'wallpaper', 
          'bg-black/60', 
          `text-${accent}-300`, 
          accent, 
          undefined,
          glowPrimary
        );
        
        resolve(customTheme);
      } catch (err) {
        console.warn('[colorExtractor] Extraction error:', err);
        resolve(fallbackTheme);
      }
    };
    img.onerror = () => {
      console.warn('[colorExtractor] Image loading failed, resolving to fallback theme');
      resolve(fallbackTheme);
    };
    img.src = dataUrl;
  });
}

/**
 * Downscale and compress high-resolution wallpapers (e.g. 4K/8K or 20MB files)
 * into a lightweight GPU-friendly texture (max 1920x1080 WebP/JPEG ~300KB)
 * to prevent GPU texture thrashing and backdrop-filter freezing.
 */
export function resizeAndOptimizeImage(file: File, maxDim = 1920, quality = 0.85): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read wallpaper file'));
    reader.onload = (e) => {
      const src = e.target?.result as string;
      if (!src) return reject(new Error('Empty image payload'));

      const img = new Image();
      img.onerror = () => reject(new Error('Failed to parse image for optimization'));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, width);
        canvas.height = Math.max(1, height);
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) {
          resolve(src);
          return;
        }

        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, width, height);

        // Export as WebP if supported, otherwise JPEG fallback
        try {
          const webpData = canvas.toDataURL('image/webp', quality);
          if (webpData.startsWith('data:image/webp')) {
            resolve(webpData);
            return;
          }
        } catch {}

        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  });
}
