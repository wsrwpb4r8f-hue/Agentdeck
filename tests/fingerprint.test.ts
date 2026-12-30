import { describe, expect, it } from 'vitest';
import {
  FINGERPRINT_PRESETS,
  buildAcceptLanguage,
  getFingerprintPreset,
  isValidLocale,
  isValidTimezone,
  normalizeFingerprintConfig,
  resolveFingerprint,
  resolveScreenSize,
  sanitizeUserAgent,
  summarizeFingerprint,
} from '../src/core/fingerprint';

describe('fingerprint isolation presets & resolution', () => {
  it('ships plausible desktop presets', () => {
    expect(FINGERPRINT_PRESETS.map((p) => p.id)).toEqual(['chrome-win', 'chrome-mac', 'safari-mac', 'chrome-linux']);
    for (const p of FINGERPRINT_PRESETS) {
      expect(p.userAgent).toContain('Mozilla/5.0');
      expect(p.userAgent).not.toMatch(/Electron|AgentDeck/i);
      expect(isValidTimezone(p.timezone)).toBe(true);
      expect(isValidLocale(p.locale)).toBe(true);
      expect(p.screenWidth).toBeGreaterThanOrEqual(1280);
      expect(p.screenHeight).toBeGreaterThanOrEqual(720);
    }
    expect(getFingerprintPreset('chrome-win')?.timezone).toBe('Asia/Shanghai');
    expect(getFingerprintPreset('nope')).toBeUndefined();
  });

  it('validates timezone / locale / UA and sanitizes configs', () => {
    expect(isValidTimezone('Asia/Tokyo')).toBe(true);
    expect(isValidTimezone('Mars/Phobos')).toBe(false);
    expect(isValidTimezone('')).toBe(false);
    expect(isValidLocale('zh-CN')).toBe(true);
    expect(isValidLocale('en_US')).toBe(true);
    expect(isValidLocale('not a locale!')).toBe(false);
    expect(sanitizeUserAgent(' Mozilla/5.0 test ')).toBe('Mozilla/5.0 test');
    expect(sanitizeUserAgent('bad\r\nheader')).toBeNull();
    expect(sanitizeUserAgent('x'.repeat(600))).toBeNull();

    expect(normalizeFingerprintConfig({ enabled: true, timezone: 'Bad/Zone', locale: 'xx-YY', screenWidth: 1920, screenHeight: 1080, userAgent: 'Mozilla/5.0 X' })).toEqual({
      enabled: true,
      locale: 'xx-YY',
      screenWidth: 1920,
      screenHeight: 1080,
      userAgent: 'Mozilla/5.0 X',
    });
    expect(normalizeFingerprintConfig({ screenWidth: 10 })).toBeUndefined();
    expect(normalizeFingerprintConfig(null)).toBeUndefined();
  });

  it('resolves preset defaults, explicit overrides and proxy exit-region timezone alignment', () => {
    const off = resolveFingerprint({});
    expect(off.enabled).toBe(false);
    expect(off.userAgent).toBeNull();
    expect(resolveScreenSize(off)).toBeNull();

    const preset = resolveFingerprint({ fingerprint: { preset: 'chrome-win' } });
    expect(preset.enabled).toBe(true);
    expect(preset.timezone).toBe('Asia/Shanghai');
    expect(preset.locale).toBe('zh-CN');
    expect(resolveScreenSize(preset)).toEqual({ width: 1920, height: 1080 });
    expect(buildAcceptLanguage(preset.locale)).toBe('zh-CN,zh;q=0.9,en;q=0.8');

    const override = resolveFingerprint({ fingerprint: { enabled: true, preset: 'chrome-win', timezone: 'Europe/Berlin', locale: 'de-DE' } });
    expect(override.timezone).toBe('Europe/Berlin');
    expect(override.locale).toBe('de-DE');

    // timezone alignment wins over preset/explicit timezone when exit timezone is known
    const aligned = resolveFingerprint({
      fingerprint: { enabled: true, preset: 'chrome-win', timezone: 'Europe/Berlin' },
      timezoneAlign: true,
      exitTimezone: 'Asia/Tokyo',
    });
    expect(aligned.timezone).toBe('Asia/Tokyo');
    expect(aligned.timezoneFromExitRegion).toBe(true);
    expect(aligned.enabled).toBe(true);

    // alignment alone (no fingerprint) still enables the timezone override
    const alignOnly = resolveFingerprint({ timezoneAlign: true, exitTimezone: 'America/New_York' });
    expect(alignOnly.enabled).toBe(true);
    expect(alignOnly.timezone).toBe('America/New_York');
    expect(alignOnly.locale).toBeNull();
  });

  it('summarizes the resolved fingerprint for UI display', () => {
    const r = resolveFingerprint({ fingerprint: { preset: 'chrome-linux' } });
    expect(summarizeFingerprint(r)).toContain('chrome-linux');
    expect(summarizeFingerprint(r)).toContain('en-GB');
    expect(summarizeFingerprint(r)).toContain('1920×1080');
    expect(summarizeFingerprint(resolveFingerprint({}))).toBe('off');
    expect(buildAcceptLanguage(null)).toBeNull();
  });
});
